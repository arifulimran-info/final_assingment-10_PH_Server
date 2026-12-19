import { Router } from 'express';
import { z } from 'zod';
import { col, slugify } from '../config/db.js';
import { authenticate, authorize } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { ApiError, asyncHandler, escapeRegex, notify, oid, pageMeta, timelineEntry, userFilter, isOid } from '../utils/helpers.js';
import { PAYABLE_STATES, ROLES } from '../utils/constants.js';
import { categorySchema, packageUpdateSchema, pagingFields } from '../validators/schemas.js';
import { decorateBooking } from '../services/booking.js';
import { awaitingPayments, bookingStats, bookingsPerManager, paymentStats } from '../services/analytics.js';
import { getStripe } from '../services/stripe.js';
import { ObjectId } from 'mongodb';

const router = Router();
router.use(authenticate, authorize(ROLES.ADMIN));

const USER_PROJECTION = { name: 1, email: 1, image: 1, role: 1, status: 1, phone: 1, address: 1, createdAt: 1, businessName: 1, businessDescription: 1, businessPhone: 1, businessAddress: 1, businessImage: 1 };
const rx = (s) => ({ $regex: escapeRegex(s), $options: 'i' });
const listQ = (extra = {}) => z.object({ ...pagingFields, search: z.string().trim().max(100).optional(), ...extra });

async function loadUser(id) {
  if (!isOid(id)) throw new ApiError(400, 'Invalid user id');
  const u = await col('user').findOne(userFilter(id), { projection: USER_PROJECTION });
  if (!u) throw new ApiError(404, 'User not found');
  return u;
}

/* ================= overview (platform-wide aggregation) ================= */
router.get('/overview', asyncHandler(async (_req, res) => {
  const [customers, managers, packages, bs, ps, perManager, awaiting] = await Promise.all([
    col('user').countDocuments({ role: { $nin: ['manager', 'admin'] } }),
    col('user').countDocuments({ role: 'manager' }),
    col('packages').countDocuments({ isDeleted: { $ne: true } }),
    bookingStats({}),
    paymentStats({}),
    bookingsPerManager(8),
    awaitingPayments({}, 8),
  ]);
  res.json({
    success: true,
    data: {
      totalCustomers: customers,
      totalManagers: managers,
      totalPackages: packages,
      totalBookings: bs.totals.total,
      totalCompletedEvents: bs.totals.completed,
      totalRevenue: ps.totalRevenue,
      successfulTransactions: ps.successfulTransactions,
      completedBookingsAwaitingPayment: bs.totals.awaitingPaymentCount,
      awaitingPaymentAmount: bs.totals.awaitingPaymentAmount,
      monthlyRevenue: ps.monthlyRevenue,
      monthlyBookings: bs.monthlyBookings,
      statusDistribution: bs.statusDistribution,
      popularPackages: bs.popularPackages,
      bookingsPerManager: perManager,
      transactionsByStatus: ps.byStatus,
      awaitingPaymentBookings: awaiting.map(decorateBooking),
    },
  });
}));

/* ================= managers ================= */
router.get('/managers', validate(listQ({ status: z.enum(['active', 'inactive']).optional() }), 'query'), asyncHandler(async (req, res) => {
  const { page, limit, search, status } = req.validQuery;
  const filter = { role: 'manager' };
  if (status === 'inactive') filter.status = 'inactive';
  if (status === 'active') filter.status = { $ne: 'inactive' };
  if (search) filter.$or = [{ name: rx(search) }, { email: rx(search) }, { businessName: rx(search) }];
  const [total, users] = await Promise.all([
    col('user').countDocuments(filter),
    col('user').find(filter).project(USER_PROJECTION).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).toArray(),
  ]);
  const ids = users.map((u) => String(u._id));
  const [pk, bk] = await Promise.all([
    col('packages').aggregate([{ $match: { managerId: { $in: ids }, isDeleted: { $ne: true } } }, { $group: { _id: '$managerId', n: { $sum: 1 } } }]).toArray(),
    col('bookings').aggregate([{ $match: { managerId: { $in: ids } } }, { $group: { _id: '$managerId', n: { $sum: 1 } } }]).toArray(),
  ]);
  const pm = Object.fromEntries(pk.map((x) => [x._id, x.n]));
  const bm = Object.fromEntries(bk.map((x) => [x._id, x.n]));
  res.json({ success: true, data: users.map((u) => ({ ...u, id: String(u._id), totalPackages: pm[String(u._id)] || 0, totalBookings: bm[String(u._id)] || 0 })), pagination: pageMeta(total, page, limit) });
}));

// "Add or authorize": promote an already-registered user to Catering Manager.
router.post('/managers', validate(z.object({ email: z.string().trim().toLowerCase().email('Enter a valid email address') })), asyncHandler(async (req, res) => {
  const user = await col('user').findOne({ email: req.body.email });
  if (!user) throw new ApiError(404, 'No registered user found with this email. Ask them to register first, then authorize them here.', { email: 'No registered user with this email' });
  if (user.role === 'admin') throw new ApiError(400, 'This user is an admin');
  if (user.role === 'manager') throw new ApiError(409, 'This user is already a Catering Manager');
  await col('user').updateOne({ _id: user._id }, { $set: { role: 'manager', status: 'active', managerAuthorizedAt: new Date(), managerAuthorizedBy: req.user.id, updatedAt: new Date() } });
  await col('packages').updateMany({ managerId: String(user._id) }, { $set: { managerInactive: false } });
  await notify(String(user._id), { title: 'You are now a Catering Manager', message: 'An admin authorized your account. Open your manager dashboard to create packages.', type: 'account', link: '/dashboard/manager' });
  res.status(201).json({ success: true, message: `${user.name} is now a Catering Manager` });
}));

router.get('/managers/:id', asyncHandler(async (req, res) => {
  const manager = await loadUser(req.params.id);
  if (manager.role !== 'manager') throw new ApiError(404, 'Catering manager not found');
  const managerId = String(manager._id);
  const [packages, bookings, bs, ps] = await Promise.all([
    col('packages').find({ managerId, isDeleted: { $ne: true } }).project({ menuItems: 0, description: 0 }).sort({ createdAt: -1 }).toArray(),
    col('bookings').find({ managerId }).sort({ createdAt: -1 }).limit(30).toArray(),
    bookingStats({ managerId }),
    paymentStats({ managerId }),
  ]);
  res.json({ success: true, data: { manager: { ...manager, id: managerId }, packages, bookings: bookings.map(decorateBooking), stats: { bookings: bs.totals, revenue: ps.totalRevenue, successfulTransactions: ps.successfulTransactions } } });
}));

router.patch('/managers/:id/status', validate(z.object({ status: z.enum(['active', 'inactive']) })), asyncHandler(async (req, res) => {
  const manager = await loadUser(req.params.id);
  if (manager.role !== 'manager') throw new ApiError(400, 'This user is not a Catering Manager');
  const managerId = String(manager._id);
  await col('user').updateOne({ _id: manager._id }, { $set: { status: req.body.status, updatedAt: new Date() } });
  // hide / restore their packages on the public site
  await col('packages').updateMany({ managerId }, { $set: { managerInactive: req.body.status === 'inactive' } });
  res.json({ success: true, message: `Manager account ${req.body.status === 'active' ? 'activated' : 'deactivated'}` });
}));

/* ================= customers / users ================= */
router.get('/customers', validate(listQ({ role: z.enum(['customer', 'manager', 'admin', 'all']).optional().default('customer') }), 'query'), asyncHandler(async (req, res) => {
  const { page, limit, search, role } = req.validQuery;
  const filter = {};
  if (role === 'customer') filter.role = { $nin: ['manager', 'admin'] };
  else if (role !== 'all') filter.role = role;
  if (search) filter.$or = [{ name: rx(search) }, { email: rx(search) }];
  const [total, users] = await Promise.all([
    col('user').countDocuments(filter),
    col('user').find(filter).project(USER_PROJECTION).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).toArray(),
  ]);
  res.json({ success: true, data: users.map((u) => ({ ...u, id: String(u._id), role: u.role || 'customer' })), pagination: pageMeta(total, page, limit) });
}));

router.get('/customers/:id', asyncHandler(async (req, res) => {
  const user = await loadUser(req.params.id);
  const customerId = String(user._id);
  const [bookings, bs, paid] = await Promise.all([
    col('bookings').find({ customerId }).sort({ createdAt: -1 }).limit(20).toArray(),
    bookingStats({ customerId }),
    col('transactions').aggregate([{ $match: { customerId, status: 'Paid' } }, { $group: { _id: null, total: { $sum: '$amount' } } }]).toArray(),
  ]);
  res.json({ success: true, data: { user: { ...user, id: customerId, role: user.role || 'customer' }, bookings: bookings.map(decorateBooking), stats: { ...bs.totals, totalPaid: paid[0]?.total || 0 } } });
}));

router.patch('/customers/:id/role', validate(z.object({ role: z.enum(['customer', 'manager', 'admin']) })), asyncHandler(async (req, res) => {
  const user = await loadUser(req.params.id);
  const userId = String(user._id);
  if (userId === req.user.id) throw new ApiError(400, 'You cannot change your own role');
  const { role } = req.body;
  const set = { role, updatedAt: new Date() };
  if (role === 'manager') Object.assign(set, { status: 'active', managerAuthorizedAt: new Date(), managerAuthorizedBy: req.user.id });
  await col('user').updateOne({ _id: user._id }, { $set: set });
  // packages are only publicly visible while the owner is a manager
  await col('packages').updateMany({ managerId: userId }, { $set: { managerInactive: role !== 'manager' || user.status === 'inactive' } });
  await notify(userId, { title: 'Your role was updated', message: `Your account role is now: ${role}.`, type: 'account', link: `/dashboard/${role}` });
  res.json({ success: true, message: `${user.name} is now ${role === 'admin' ? 'an admin' : `a ${role}`}` });
}));

/* ================= packages ================= */
router.get('/packages', validate(listQ({ category: z.string().optional(), managerId: z.string().optional(), status: z.enum(['active', 'inactive']).optional(), visibility: z.enum(['published', 'hidden']).optional() }), 'query'), asyncHandler(async (req, res) => {
  const { page, limit, search, category, managerId, status, visibility } = req.validQuery;
  const filter = { isDeleted: { $ne: true } };
  if (search) filter.name = rx(search);
  if (category) filter.category = category;
  if (managerId) filter.managerId = managerId;
  if (status) filter.status = status;
  if (visibility) filter.visibility = visibility;
  const [total, data] = await Promise.all([
    col('packages').countDocuments(filter),
    col('packages').find(filter).project({ description: 0 }).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).toArray(),
  ]);
  res.json({ success: true, data, pagination: pageMeta(total, page, limit) });
}));

router.get('/packages/:id', asyncHandler(async (req, res) => {
  const pkg = await col('packages').findOne({ _id: oid(req.params.id, 'package id'), isDeleted: { $ne: true } });
  if (!pkg) throw new ApiError(404, 'Package not found');
  res.json({ success: true, data: pkg });
}));

router.put('/packages/:id', validate(packageUpdateSchema), asyncHandler(async (req, res) => {
  const set = { ...req.body, updatedAt: new Date() };
  if (set.category) {
    if (!(await col('categories').findOne({ name: set.category }))) throw new ApiError(400, 'Selected category does not exist', { category: 'Select a valid category' });
  }
  if (set.menuItems) {
    set.menuItems = set.menuItems.map((i) => ({ id: i.id || new ObjectId().toString(), name: i.name, image: i.image || '', description: i.description, category: i.category }));
    set.menuCount = set.menuItems.length;
  }
  const updated = await col('packages').findOneAndUpdate({ _id: oid(req.params.id, 'package id'), isDeleted: { $ne: true } }, { $set: set }, { returnDocument: 'after' });
  if (!updated) throw new ApiError(404, 'Package not found');
  res.json({ success: true, message: 'Package updated', data: updated });
}));

router.patch('/packages/:id/visibility', validate(z.object({ visibility: z.enum(['published', 'hidden']).optional(), featured: z.boolean().optional() }).refine((d) => d.visibility !== undefined || d.featured !== undefined, { message: 'Provide visibility or featured' })), asyncHandler(async (req, res) => {
  const updated = await col('packages').findOneAndUpdate({ _id: oid(req.params.id, 'package id'), isDeleted: { $ne: true } }, { $set: { ...req.body, updatedAt: new Date() } }, { returnDocument: 'after' });
  if (!updated) throw new ApiError(404, 'Package not found');
  if (req.body.visibility === 'hidden') {
    await notify(updated.managerId, { title: 'Package hidden by admin', message: `"${updated.name}" is no longer visible to customers. Contact support for details.`, type: 'package', link: '/dashboard/manager/packages' });
  }
  res.json({ success: true, message: 'Package visibility updated', data: updated });
}));

router.delete('/packages/:id', asyncHandler(async (req, res) => {
  const _id = oid(req.params.id, 'package id');
  const pkg = await col('packages').findOne({ _id, isDeleted: { $ne: true } });
  if (!pkg) throw new ApiError(404, 'Package not found');
  const hasBookings = await col('bookings').countDocuments({ packageId: String(_id) }, { limit: 1 });
  if (hasBookings) {
    await col('packages').updateOne({ _id }, { $set: { isDeleted: true, visibility: 'hidden', status: 'inactive', deletedAt: new Date() } });
  } else {
    await col('packages').deleteOne({ _id });
    await col('wishlist').deleteMany({ packageId: String(_id) });
  }
  await notify(pkg.managerId, { title: 'Package removed by admin', message: `"${pkg.name}" was removed from the platform.`, type: 'package', link: '/dashboard/manager/packages' });
  res.json({ success: true, message: 'Package removed. Booking history was preserved.' });
}));

/* ================= categories ================= */
router.post('/categories', validate(categorySchema), asyncHandler(async (req, res) => {
  const now = new Date();
  const doc = { ...req.body, slug: slugify(req.body.name), createdAt: now, updatedAt: now };
  if (await col('categories').findOne({ $or: [{ slug: doc.slug }, { name: doc.name }] })) throw new ApiError(409, 'A category with this name already exists', { name: 'Category already exists' });
  const r = await col('categories').insertOne(doc);
  res.status(201).json({ success: true, message: 'Category created', data: { ...doc, _id: r.insertedId } });
}));

router.put('/categories/:id', validate(categorySchema), asyncHandler(async (req, res) => {
  const _id = oid(req.params.id, 'category id');
  const existing = await col('categories').findOne({ _id });
  if (!existing) throw new ApiError(404, 'Category not found');
  const slug = slugify(req.body.name);
  if (await col('categories').findOne({ slug, _id: { $ne: _id } })) throw new ApiError(409, 'A category with this name already exists', { name: 'Category already exists' });
  const updated = await col('categories').findOneAndUpdate({ _id }, { $set: { ...req.body, slug, updatedAt: new Date() } }, { returnDocument: 'after' });
  if (existing.name !== req.body.name) await col('packages').updateMany({ category: existing.name }, { $set: { category: req.body.name } });
  res.json({ success: true, message: 'Category updated', data: updated });
}));

router.delete('/categories/:id', asyncHandler(async (req, res) => {
  const _id = oid(req.params.id, 'category id');
  const cat = await col('categories').findOne({ _id });
  if (!cat) throw new ApiError(404, 'Category not found');
  const inUse = await col('packages').countDocuments({ category: cat.name, isDeleted: { $ne: true } });
  if (inUse) throw new ApiError(409, `This category is used by ${inUse} package(s). Reassign or remove them first.`);
  await col('categories').deleteOne({ _id });
  res.json({ success: true, message: 'Category deleted' });
}));

/* ================= bookings ================= */
const bookingsQ = listQ({
  managerId: z.string().optional(), status: z.string().optional(), paymentStatus: z.string().optional(),
  eventFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), eventTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  flagged: z.enum(['true']).optional(), reported: z.enum(['true']).optional(), awaitingPayment: z.enum(['true']).optional(),
});

router.get('/bookings', validate(bookingsQ, 'query'), asyncHandler(async (req, res) => {
  const { page, limit, search, managerId, status, paymentStatus, eventFrom, eventTo, flagged, reported, awaitingPayment } = req.validQuery;
  const filter = {};
  if (search) filter.$or = [{ customerName: rx(search) }, { bookingCode: rx(search) }];
  if (managerId) filter.managerId = managerId;
  if (status) filter.status = status;
  if (paymentStatus) filter.paymentStatus = paymentStatus;
  if (eventFrom || eventTo) filter.eventDate = { ...(eventFrom ? { $gte: new Date(`${eventFrom}T00:00:00Z`) } : {}), ...(eventTo ? { $lte: new Date(`${eventTo}T00:00:00Z`) } : {}) };
  if (flagged) filter.flagged = true;
  if (reported) filter['report.status'] = 'open';
  if (awaitingPayment) { filter.status = 'Completed'; filter.paymentStatus = { $in: PAYABLE_STATES }; }
  const [total, data] = await Promise.all([
    col('bookings').countDocuments(filter),
    col('bookings').find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).toArray(),
  ]);
  res.json({ success: true, data: data.map(decorateBooking), pagination: pageMeta(total, page, limit) });
}));

router.get('/awaiting-payments', asyncHandler(async (_req, res) => {
  const data = await awaitingPayments({}, 100);
  res.json({ success: true, data: data.map(decorateBooking) });
}));

router.patch('/bookings/:id/moderation', validate(z.object({ action: z.enum(['flag', 'unflag', 'resolve_report', 'dismiss_report', 'cancel']), note: z.string().trim().max(500).optional().default('') })), asyncHandler(async (req, res) => {
  const { action, note } = req.body;
  const _id = oid(req.params.id, 'booking id');
  const booking = await col('bookings').findOne({ _id });
  if (!booking) throw new ApiError(404, 'Booking not found');
  const now = new Date();
  const set = { updatedAt: now };
  let message = '';
  let entry = '';

  if (action === 'flag') { Object.assign(set, { flagged: true, flagReason: note || 'Flagged by admin' }); message = 'Booking flagged'; entry = `Flagged: ${note}`; }
  if (action === 'unflag') { Object.assign(set, { flagged: false, flagReason: '' }); message = 'Flag removed'; entry = 'Flag removed'; }
  if (action === 'resolve_report' || action === 'dismiss_report') {
    if (!booking.report) throw new ApiError(400, 'This booking has no reported issue');
    const st = action === 'resolve_report' ? 'resolved' : 'dismissed';
    set.report = { ...booking.report, status: st, resolutionNote: note, resolvedBy: req.user.id, resolvedAt: now };
    message = `Report ${st}`; entry = `Report ${st}: ${note}`;
    await notify(booking.customerId, { title: `Your report was ${st}`, message: note || `The admin team ${st} your report for ${booking.bookingCode}.`, type: 'report', bookingId: _id, link: `/dashboard/customer/bookings/${_id}` });
  }
  if (action === 'cancel') {
    if (['Completed', 'Cancelled', 'Rejected'].includes(booking.status) || booking.paymentStatus === 'Paid') throw new ApiError(400, 'This booking can no longer be cancelled');
    Object.assign(set, { status: 'Cancelled', cancelledAt: now, cancelledBy: 'admin', cancelReason: note });
    message = 'Booking cancelled'; entry = `Cancelled by admin: ${note}`;
    await Promise.all([booking.customerId, booking.managerId].map((u) => notify(u, { title: 'Booking cancelled by admin', message: `${booking.bookingCode} was cancelled by the platform admin. ${note}`, type: 'booking', bookingId: _id })));
  }
  const updated = await col('bookings').findOneAndUpdate({ _id }, { $set: set, $push: { timeline: timelineEntry(set.status || booking.status, 'admin', entry) } }, { returnDocument: 'after' });
  res.json({ success: true, message, data: decorateBooking(updated) });
}));

/* ================= transactions ================= */
router.get('/transactions', validate(listQ({ status: z.enum(['Pending', 'Paid', 'Failed', 'Refunded']).optional(), managerId: z.string().optional() }), 'query'), asyncHandler(async (req, res) => {
  const { page, limit, search, status, managerId } = req.validQuery;
  const filter = {};
  if (status) filter.status = status;
  if (managerId) filter.managerId = managerId;
  if (search) filter.$or = [{ customerName: rx(search) }, { transactionId: rx(search) }, { bookingCode: rx(search) }, { managerName: rx(search) }];
  const [total, data, ps, awaiting] = await Promise.all([
    col('transactions').countDocuments(filter),
    col('transactions').find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).toArray(),
    paymentStats({}),
    awaitingPayments({}, 50),
  ]);
  res.json({
    success: true, data,
    summary: { totalRevenue: ps.totalRevenue, successfulTransactions: ps.successfulTransactions, byStatus: ps.byStatus, monthlyRevenue: ps.monthlyRevenue },
    awaitingPaymentBookings: awaiting.map(decorateBooking),
    pagination: pageMeta(total, page, limit),
  });
}));

router.get('/transactions/:id', asyncHandler(async (req, res) => {
  const tx = await col('transactions').findOne({ _id: oid(req.params.id, 'transaction id') });
  if (!tx) throw new ApiError(404, 'Transaction not found');
  const booking = await col('bookings').findOne({ _id: oid(tx.bookingId) });
  res.json({ success: true, data: { ...tx, booking: decorateBooking(booking) } });
}));

router.post('/transactions/:id/refund', asyncHandler(async (req, res) => {
  const tx = await col('transactions').findOne({ _id: oid(req.params.id, 'transaction id') });
  if (!tx) throw new ApiError(404, 'Transaction not found');
  if (tx.status !== 'Paid') throw new ApiError(400, 'Only paid transactions can be refunded');
  if (!tx.paymentIntentId) throw new ApiError(400, 'This transaction has no payment reference to refund');
  await getStripe().refunds.create({ payment_intent: tx.paymentIntentId });
  const now = new Date();
  await col('transactions').updateOne({ _id: tx._id }, { $set: { status: 'Refunded', refundedAt: now, updatedAt: now } });
  await col('bookings').updateOne({ _id: oid(tx.bookingId) }, { $set: { paymentStatus: 'Refunded', updatedAt: now }, $push: { timeline: timelineEntry('Completed', 'admin', `Payment ${tx.transactionId} refunded`) } });
  await notify(tx.customerId, { title: 'Payment refunded', message: `Your payment of ${tx.amount.toLocaleString()} ${tx.currency.toUpperCase()} (${tx.transactionId}) was refunded.`, type: 'payment', bookingId: tx.bookingId });
  res.json({ success: true, message: 'Transaction refunded successfully' });
}));

/* ================= contact messages ================= */
router.get('/messages', validate(z.object(pagingFields), 'query'), asyncHandler(async (req, res) => {
  const { page, limit } = req.validQuery;
  const [total, data] = await Promise.all([
    col('messages').countDocuments({}),
    col('messages').find({}).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).toArray(),
  ]);
  res.json({ success: true, data, pagination: pageMeta(total, page, limit) });
}));

export default router;
