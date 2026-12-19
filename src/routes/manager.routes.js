import { Router } from 'express';
import { z } from 'zod';
import { ObjectId } from 'mongodb';
import { col } from '../config/db.js';
import { authenticate, authorize } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { ApiError, asyncHandler, escapeRegex, notify, oid, pageMeta, timelineEntry, userFilter } from '../utils/helpers.js';
import { EVENT_FLOW, ROLES } from '../utils/constants.js';
import { decisionSchema, eventStatusSchema, packageSchema, pagingFields } from '../validators/schemas.js';
import { decorateBooking, todayUTC } from '../services/booking.js';
import { awaitingPayments, bookingStats, paymentStats } from '../services/analytics.js';

const router = Router();
router.use(authenticate, authorize(ROLES.MANAGER));

/* ================= overview (aggregation pipelines) ================= */
router.get('/overview', asyncHandler(async (req, res) => {
  const managerId = req.user.id;
  const [totalPackages, bs, ps, awaiting] = await Promise.all([
    col('packages').countDocuments({ managerId, isDeleted: { $ne: true } }),
    bookingStats({ managerId }),
    paymentStats({ managerId }),
    awaitingPayments({ managerId }, 8),
  ]);
  res.json({
    success: true,
    data: {
      totalPackages,
      totalBookingRequests: bs.totals.total,
      pendingRequests: bs.totals.pending,
      confirmedBookings: bs.totals.confirmed,
      completedEvents: bs.totals.completed,
      totalRevenue: ps.totalRevenue,
      completedEventsAwaitingPayment: bs.totals.awaitingPaymentCount,
      awaitingPaymentAmount: bs.totals.awaitingPaymentAmount,
      revenueReceived: ps.totalRevenue,
      successfulTransactions: ps.successfulTransactions,
      monthlyRevenue: ps.monthlyRevenue,
      monthlyBookings: bs.monthlyBookings,
      statusDistribution: bs.statusDistribution,
      popularPackages: bs.popularPackages,
      awaitingPaymentBookings: awaiting.map(decorateBooking),
    },
  });
}));

/* ================= packages CRUD (menu items are embedded) ================= */
const prepareMenu = (items) =>
  items.map((i) => ({ id: i.id || new ObjectId().toString(), name: i.name, image: i.image || '', description: i.description, category: i.category }));

async function assertCategory(name) {
  const c = await col('categories').findOne({ name });
  if (!c) throw new ApiError(400, 'Selected category does not exist', { category: 'Select a valid category' });
}

router.get('/packages', validate(z.object({ ...pagingFields, search: z.string().trim().max(100).optional(), status: z.enum(['active', 'inactive']).optional() }), 'query'), asyncHandler(async (req, res) => {
  const { page, limit, search, status } = req.validQuery;
  const filter = { managerId: req.user.id, isDeleted: { $ne: true } };
  if (search) filter.name = { $regex: escapeRegex(search), $options: 'i' };
  if (status) filter.status = status;
  const [total, data, counts] = await Promise.all([
    col('packages').countDocuments(filter),
    col('packages').find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).toArray(),
    col('bookings').aggregate([{ $match: { managerId: req.user.id } }, { $group: { _id: '$packageId', n: { $sum: 1 } } }]).toArray(),
  ]);
  const map = Object.fromEntries(counts.map((c) => [c._id, c.n]));
  res.json({ success: true, data: data.map((p) => ({ ...p, bookingCount: map[String(p._id)] || 0 })), pagination: pageMeta(total, page, limit) });
}));

router.post('/packages', validate(packageSchema), asyncHandler(async (req, res) => {
  await assertCategory(req.body.category);
  const me = await col('user').findOne(userFilter(req.user.id));
  const now = new Date();
  const menuItems = prepareMenu(req.body.menuItems);
  const doc = {
    ...req.body,
    menuItems,
    menuCount: menuItems.length,
    managerId: req.user.id,
    managerName: me?.name || req.user.name,
    businessName: me?.businessName || me?.name || '',
    visibility: 'published',
    featured: false,
    isDeleted: false,
    managerInactive: false,
    ratingAvg: 0,
    ratingCount: 0,
    createdAt: now,
    updatedAt: now,
  };
  const r = await col('packages').insertOne(doc);
  res.status(201).json({ success: true, message: 'Catering package created successfully', data: { ...doc, _id: r.insertedId } });
}));

router.get('/packages/:id', asyncHandler(async (req, res) => {
  const pkg = await col('packages').findOne({ _id: oid(req.params.id, 'package id'), managerId: req.user.id, isDeleted: { $ne: true } });
  if (!pkg) throw new ApiError(404, 'Package not found');
  res.json({ success: true, data: pkg });
}));

router.put('/packages/:id', validate(packageSchema), asyncHandler(async (req, res) => {
  await assertCategory(req.body.category);
  const menuItems = prepareMenu(req.body.menuItems);
  const updated = await col('packages').findOneAndUpdate(
    { _id: oid(req.params.id, 'package id'), managerId: req.user.id, isDeleted: { $ne: true } },
    { $set: { ...req.body, menuItems, menuCount: menuItems.length, updatedAt: new Date() } },
    { returnDocument: 'after' }
  );
  if (!updated) throw new ApiError(404, 'Package not found');
  res.json({ success: true, message: 'Package updated successfully', data: updated });
}));

router.patch('/packages/:id/status', validate(z.object({ status: z.enum(['active', 'inactive']) })), asyncHandler(async (req, res) => {
  const r = await col('packages').updateOne({ _id: oid(req.params.id, 'package id'), managerId: req.user.id, isDeleted: { $ne: true } }, { $set: { status: req.body.status, updatedAt: new Date() } });
  if (!r.matchedCount) throw new ApiError(404, 'Package not found');
  res.json({ success: true, message: `Package marked as ${req.body.status}` });
}));

// Packages that have bookings are archived (soft-deleted) so booking history is never affected.
router.delete('/packages/:id', asyncHandler(async (req, res) => {
  const _id = oid(req.params.id, 'package id');
  const pkg = await col('packages').findOne({ _id, managerId: req.user.id, isDeleted: { $ne: true } });
  if (!pkg) throw new ApiError(404, 'Package not found');
  const hasBookings = await col('bookings').countDocuments({ packageId: String(_id) }, { limit: 1 });
  if (hasBookings) {
    await col('packages').updateOne({ _id }, { $set: { isDeleted: true, visibility: 'hidden', status: 'inactive', deletedAt: new Date() } });
    return res.json({ success: true, archived: true, message: 'Package removed. Existing booking records were preserved.' });
  }
  await col('packages').deleteOne({ _id });
  await col('wishlist').deleteMany({ packageId: String(_id) });
  res.json({ success: true, archived: false, message: 'Package deleted successfully' });
}));

/* ================= booking requests ================= */
router.get('/bookings', validate(z.object({ ...pagingFields, status: z.string().optional(), search: z.string().trim().max(100).optional() }), 'query'), asyncHandler(async (req, res) => {
  const { page, limit, status, search } = req.validQuery;
  const filter = { managerId: req.user.id };
  if (status) filter.status = status;
  if (search) filter.$or = [{ customerName: { $regex: escapeRegex(search), $options: 'i' } }, { bookingCode: { $regex: escapeRegex(search), $options: 'i' } }];
  const [total, data] = await Promise.all([
    col('bookings').countDocuments(filter),
    col('bookings').find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).toArray(),
  ]);
  res.json({ success: true, data: data.map(decorateBooking), pagination: pageMeta(total, page, limit) });
}));

// Accept / reject. The manager can NEVER change the price - there is no price input here at all.
router.patch('/bookings/:id/decision', validate(decisionSchema), asyncHandler(async (req, res) => {
  const { action, reason } = req.body;
  const accept = action === 'accept';
  const status = accept ? 'Confirmed' : 'Rejected';
  const now = new Date();
  const updated = await col('bookings').findOneAndUpdate(
    { _id: oid(req.params.id, 'booking id'), managerId: req.user.id, status: 'Pending' },
    { $set: { status, decidedAt: now, updatedAt: now, ...(accept ? { confirmedAt: now } : { rejectionReason: reason }) }, $push: { timeline: timelineEntry(status, 'manager', accept ? 'Booking accepted' : reason) } },
    { returnDocument: 'after' }
  );
  if (!updated) throw new ApiError(400, 'Only pending booking requests assigned to you can be accepted or rejected');
  await notify(updated.customerId, {
    title: accept ? 'Booking confirmed' : 'Booking rejected',
    message: accept
      ? `Your booking for "${updated.packageSnapshot.name}" on ${updated.eventDate.toISOString().slice(0, 10)} was accepted. No payment is needed now.`
      : `Your booking for "${updated.packageSnapshot.name}" was rejected. Reason: ${reason}`,
    type: 'booking', bookingId: updated._id, link: `/dashboard/customer/bookings/${updated._id}`,
  });
  res.json({ success: true, message: accept ? 'Booking accepted and confirmed' : 'Booking rejected', data: decorateBooking(updated) });
}));

/* ================= confirmed events ================= */
router.get('/events', validate(z.object({ ...pagingFields, limit: z.coerce.number().int().min(1).max(200).optional().default(20), phase: z.enum(['upcoming', 'ongoing', 'completed']).optional(), from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }), 'query'), asyncHandler(async (req, res) => {
  const { page, limit, phase, from, to } = req.validQuery;
  const base = { managerId: req.user.id, status: { $in: EVENT_FLOW } };
  const filter = { ...base };
  if (phase === 'upcoming') filter.status = { $in: ['Confirmed', 'Preparation'] };
  if (phase === 'ongoing') filter.status = 'In Progress';
  if (phase === 'completed') filter.status = 'Completed';
  if (from || to) filter.eventDate = { ...(from ? { $gte: new Date(`${from}T00:00:00Z`) } : {}), ...(to ? { $lte: new Date(`${to}T00:00:00Z`) } : {}) };
  const [total, data, groups] = await Promise.all([
    col('bookings').countDocuments(filter),
    col('bookings').find(filter).sort({ eventDate: phase === 'completed' ? -1 : 1 }).skip((page - 1) * limit).limit(limit).toArray(),
    col('bookings').aggregate([{ $match: base }, { $group: { _id: '$status', n: { $sum: 1 } } }]).toArray(),
  ]);
  const g = Object.fromEntries(groups.map((x) => [x._id, x.n]));
  res.json({
    success: true,
    data: data.map((b) => ({ ...decorateBooking(b), isPast: b.eventDate < todayUTC() })),
    summary: { upcoming: (g.Confirmed || 0) + (g.Preparation || 0), ongoing: g['In Progress'] || 0, completed: g.Completed || 0 },
    pagination: pageMeta(total, page, limit),
  });
}));

// Strictly sequential workflow: Confirmed -> Preparation -> In Progress -> Completed
router.patch('/events/:id/status', validate(eventStatusSchema), asyncHandler(async (req, res) => {
  const { status, note } = req.body;
  const idx = EVENT_FLOW.indexOf(status);
  const previous = EVENT_FLOW[idx - 1];
  const now = new Date();
  const set = { status, updatedAt: now };
  if (status === 'Completed') { set.completedAt = now; set.paymentStatus = 'Awaiting Payment'; }
  const updated = await col('bookings').findOneAndUpdate(
    { _id: oid(req.params.id, 'booking id'), managerId: req.user.id, status: previous },
    { $set: set, $push: { timeline: timelineEntry(status, 'manager', note) } },
    { returnDocument: 'after' }
  );
  if (!updated) throw new ApiError(400, `Invalid status change. A booking must be "${previous}" before it can move to "${status}".`);
  await notify(updated.customerId, {
    title: status === 'Completed' ? 'Event completed - payment is now open' : `Event update: ${status}`,
    message: status === 'Completed'
      ? `Your catering service for "${updated.packageSnapshot.name}" was completed. You can now pay ${updated.totalAmount.toLocaleString()} ${updated.currency}.`
      : `Your event "${updated.packageSnapshot.name}" is now: ${status}.`,
    type: 'booking', bookingId: updated._id, link: `/dashboard/customer/bookings/${updated._id}`,
  });
  res.json({ success: true, message: `Event marked as ${status}`, data: decorateBooking(updated) });
}));

/* ================= payments & revenue ================= */
router.get('/payments', validate(z.object({ ...pagingFields, status: z.enum(['Pending', 'Paid', 'Failed', 'Refunded']).optional() }), 'query'), asyncHandler(async (req, res) => {
  const { page, limit, status } = req.validQuery;
  const managerId = req.user.id;
  const filter = { managerId, ...(status ? { status } : {}) };
  const [total, data, ps, awaiting, awaitingStats] = await Promise.all([
    col('transactions').countDocuments(filter),
    col('transactions').find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).toArray(),
    paymentStats({ managerId }),
    awaitingPayments({ managerId }, 20),
    bookingStats({ managerId }),
  ]);
  res.json({
    success: true,
    data,
    summary: {
      totalRevenueReceived: ps.totalRevenue,
      successfulTransactions: ps.successfulTransactions,
      pendingPaymentsAmount: awaitingStats.totals.awaitingPaymentAmount,
      completedBookingsAwaitingPayment: awaitingStats.totals.awaitingPaymentCount,
      monthlyRevenue: ps.monthlyRevenue,
      byStatus: ps.byStatus,
    },
    awaitingPaymentBookings: awaiting.map(decorateBooking),
    pagination: pageMeta(total, page, limit),
  });
}));

router.get('/payments/:id', asyncHandler(async (req, res) => {
  const tx = await col('transactions').findOne({ _id: oid(req.params.id, 'transaction id'), managerId: req.user.id });
  if (!tx) throw new ApiError(404, 'Transaction not found');
  const booking = await col('bookings').findOne({ _id: oid(tx.bookingId) });
  res.json({ success: true, data: { ...tx, booking: decorateBooking(booking) } });
}));

export default router;
