import { Router } from 'express';
import { z } from 'zod';
import { col } from '../config/db.js';
import { authenticate, authorize } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { ApiError, asyncHandler, code, escapeRegex, notify, notifyAdmins, oid, pageMeta, round2, timelineEntry, userFilter } from '../utils/helpers.js';
import { PUBLIC_PACKAGE_FILTER } from '../utils/constants.js';
import { bookingCreateSchema, bookingListQuery, reportSchema, reviewSchema } from '../validators/schemas.js';
import { decorateBooking, parseEventDate, todayUTC } from '../services/booking.js';
import { bookingStats } from '../services/analytics.js';

const router = Router();
router.use(authenticate);

/* ---- customer dashboard overview (aggregation) ---- */
router.get('/overview', authorize('customer'), asyncHandler(async (req, res) => {
  const customerId = req.user.id;
  const [stats, paid, recent] = await Promise.all([
    bookingStats({ customerId }),
    col('transactions').aggregate([{ $match: { customerId, status: 'Paid' } }, { $group: { _id: null, total: { $sum: '$amount' }, count: { $sum: 1 } } }]).toArray(),
    col('bookings').find({ customerId }).sort({ createdAt: -1 }).limit(5).toArray(),
  ]);
  res.json({
    success: true,
    data: {
      totalBookings: stats.totals.total,
      pendingRequests: stats.totals.pending,
      confirmedBookings: stats.totals.confirmed,
      completedEvents: stats.totals.completed,
      awaitingPayment: { count: stats.totals.awaitingPaymentCount, amount: stats.totals.awaitingPaymentAmount },
      totalAmountPaid: paid[0]?.total || 0,
      paymentsMade: paid[0]?.count || 0,
      statusDistribution: stats.statusDistribution,
      monthlyBookings: stats.monthlyBookings,
      recentBookings: recent.map(decorateBooking),
    },
  });
}));

/* ---- create a booking request ---- */
router.post('/', authorize('customer'), validate(bookingCreateSchema), asyncHandler(async (req, res) => {
  const input = req.body; // zod strips any price / total fields the client might send
  const pkg = await col('packages').findOne({ _id: oid(input.packageId, 'package id'), ...PUBLIC_PACKAGE_FILTER });
  if (!pkg) throw new ApiError(404, 'This catering package is not available for booking');

  if (input.guests < pkg.minGuests) {
    throw new ApiError(400, `This package requires at least ${pkg.minGuests} guests`, { guests: `This package requires at least ${pkg.minGuests} guests` });
  }
  const eventDate = parseEventDate(input.eventDate);
  const min = new Date(todayUTC().getTime() + 24 * 3600 * 1000);
  const max = new Date(todayUTC().getTime() + 730 * 24 * 3600 * 1000);
  if (!eventDate) throw new ApiError(400, 'Enter a valid event date', { eventDate: 'Enter a valid event date' });
  if (eventDate < min) throw new ApiError(400, 'Event date must be at least one day from today', { eventDate: 'Event date must be at least one day from today' });
  if (eventDate > max) throw new ApiError(400, 'Event date cannot be more than 2 years ahead', { eventDate: 'Event date cannot be more than 2 years ahead' });

  const dup = await col('bookings').findOne({ customerId: req.user.id, packageId: String(pkg._id), eventDate, status: 'Pending' });
  if (dup) throw new ApiError(409, 'You already have a pending request for this package on that date');

  const [manager, customer] = await Promise.all([
    col('user').findOne(userFilter(pkg.managerId)),
    col('user').findOne(userFilter(req.user.id)),
  ]);

  const pricePerPerson = pkg.pricePerPerson; // always from the database
  const now = new Date();
  const doc = {
    bookingCode: code('BK'),
    customerId: req.user.id,
    customerName: customer?.name || req.user.name,
    customerEmail: customer?.email || req.user.email,
    customerImage: customer?.image || '',
    contactPhone: input.contactPhone,
    managerId: pkg.managerId,
    managerName: manager?.name || pkg.managerName || '',
    businessName: manager?.businessName || manager?.name || pkg.businessName || '',
    packageId: String(pkg._id),
    packageSnapshot: {
      name: pkg.name,
      image: pkg.image,
      category: pkg.category,
      shortDescription: pkg.shortDescription,
      pricePerPerson,
      minGuests: pkg.minGuests,
      menuItems: pkg.menuItems,
    },
    eventType: input.eventType,
    eventDate,
    eventTime: input.eventTime,
    location: input.location,
    guests: input.guests,
    specialInstructions: input.specialInstructions,
    pricePerPerson,
    totalAmount: round2(pricePerPerson * input.guests), // calculated on the server only
    currency: 'BDT',
    status: 'Pending',
    paymentStatus: 'Unpaid',
    timeline: [timelineEntry('Pending', 'customer', 'Booking request submitted')],
    flagged: false,
    createdAt: now,
    updatedAt: now,
  };
  const r = await col('bookings').insertOne(doc);
  await notify(pkg.managerId, {
    title: 'New booking request',
    message: `${doc.customerName} requested "${pkg.name}" for ${input.guests} guests on ${input.eventDate}.`,
    type: 'booking',
    bookingId: r.insertedId,
    link: '/dashboard/manager/bookings',
  });
  res.status(201).json({ success: true, message: 'Booking request submitted successfully', data: decorateBooking({ ...doc, _id: r.insertedId }) });
}));

/* ---- list my bookings ---- */
router.get('/my', authorize('customer'), validate(bookingListQuery, 'query'), asyncHandler(async (req, res) => {
  const { page, limit, status, paymentStatus, search } = req.validQuery;
  const filter = { customerId: req.user.id };
  if (status) filter.status = status;
  if (paymentStatus) filter.paymentStatus = paymentStatus;
  if (search) filter['packageSnapshot.name'] = { $regex: escapeRegex(search), $options: 'i' };
  const [total, data] = await Promise.all([
    col('bookings').countDocuments(filter),
    col('bookings').find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).toArray(),
  ]);
  res.json({ success: true, data: data.map(decorateBooking), pagination: pageMeta(total, page, limit) });
}));

/* ---- single booking (owner customer, owner manager, or admin) ---- */
router.get('/:id', asyncHandler(async (req, res) => {
  const booking = await col('bookings').findOne({ _id: oid(req.params.id, 'booking id') });
  if (!booking) throw new ApiError(404, 'Booking not found');
  const { role, id } = req.user;
  const allowed = role === 'admin' || (role === 'customer' && booking.customerId === id) || (role === 'manager' && booking.managerId === id);
  if (!allowed) throw new ApiError(403, 'You do not have access to this booking');

  const bid = String(booking._id);
  const [transactions, review, manager] = await Promise.all([
    col('transactions').find({ bookingId: bid }).sort({ createdAt: -1 }).toArray(),
    col('reviews').findOne({ bookingId: bid }),
    col('user').findOne(userFilter(booking.managerId), { projection: { name: 1, businessName: 1, businessPhone: 1, businessAddress: 1, businessImage: 1, email: 1 } }),
  ]);
  const data = { ...decorateBooking(booking), transactions, review, manager };
  if (role === 'manager' || role === 'admin') {
    data.sameDayConfirmed = await col('bookings').countDocuments({
      managerId: booking.managerId, eventDate: booking.eventDate, _id: { $ne: booking._id },
      status: { $in: ['Confirmed', 'Preparation', 'In Progress', 'Completed'] },
    });
  }
  res.json({ success: true, data });
}));

/* ---- cancel (pending only) ---- */
router.patch('/:id/cancel', authorize('customer'), asyncHandler(async (req, res) => {
  const now = new Date();
  const updated = await col('bookings').findOneAndUpdate(
    { _id: oid(req.params.id, 'booking id'), customerId: req.user.id, status: 'Pending' },
    { $set: { status: 'Cancelled', cancelledAt: now, updatedAt: now }, $push: { timeline: timelineEntry('Cancelled', 'customer', 'Cancelled by customer') } },
    { returnDocument: 'after' }
  );
  if (!updated) throw new ApiError(400, 'Only your own pending booking requests can be cancelled');
  await notify(updated.managerId, { title: 'Booking cancelled', message: `${updated.customerName} cancelled the request for "${updated.packageSnapshot.name}".`, type: 'booking', bookingId: updated._id, link: '/dashboard/manager/bookings' });
  res.json({ success: true, message: 'Booking request cancelled', data: decorateBooking(updated) });
}));

/* ---- report an issue with a booking ---- */
router.post('/:id/report', authorize('customer'), validate(reportSchema), asyncHandler(async (req, res) => {
  const booking = await col('bookings').findOne({ _id: oid(req.params.id, 'booking id'), customerId: req.user.id });
  if (!booking) throw new ApiError(404, 'Booking not found');
  if (booking.report?.status === 'open') throw new ApiError(409, 'You already have an open report for this booking');
  await col('bookings').updateOne({ _id: booking._id }, {
    $set: { report: { reason: req.body.reason, status: 'open', reportedBy: req.user.id, reportedAt: new Date() }, updatedAt: new Date() },
    $push: { timeline: timelineEntry(booking.status, 'customer', 'Issue reported to admin') },
  });
  await notifyAdmins({ title: 'Booking issue reported', message: `${booking.customerName} reported ${booking.bookingCode}.`, type: 'report', bookingId: booking._id, link: '/dashboard/admin/bookings' });
  res.json({ success: true, message: 'Your report has been sent to the admin team' });
}));

/* ---- review a completed service ---- */
router.post('/:id/review', authorize('customer'), validate(reviewSchema), asyncHandler(async (req, res) => {
  const booking = await col('bookings').findOne({ _id: oid(req.params.id, 'booking id'), customerId: req.user.id });
  if (!booking) throw new ApiError(404, 'Booking not found');
  if (booking.status !== 'Completed') throw new ApiError(400, 'You can review a service only after it is completed');
  const customer = await col('user').findOne(userFilter(req.user.id), { projection: { name: 1, image: 1 } });
  try {
    await col('reviews').insertOne({
      bookingId: String(booking._id), packageId: booking.packageId, packageName: booking.packageSnapshot.name,
      managerId: booking.managerId, customerId: req.user.id, customerName: customer?.name || req.user.name,
      customerImage: customer?.image || '', rating: req.body.rating, comment: req.body.comment, createdAt: new Date(),
    });
  } catch (e) {
    if (e?.code === 11000) throw new ApiError(409, 'You have already reviewed this booking');
    throw e;
  }
  const [agg] = await col('reviews').aggregate([{ $match: { packageId: booking.packageId } }, { $group: { _id: null, avg: { $avg: '$rating' }, count: { $sum: 1 } } }]).toArray();
  await col('packages').updateOne({ _id: oid(booking.packageId) }, { $set: { ratingAvg: Math.round((agg?.avg || 0) * 10) / 10, ratingCount: agg?.count || 0 } });
  await notify(booking.managerId, { title: 'New review', message: `${customer?.name || 'A customer'} rated "${booking.packageSnapshot.name}" ${req.body.rating}/5.`, type: 'review', bookingId: booking._id, link: '/dashboard/manager/packages' });
  res.status(201).json({ success: true, message: 'Thank you for your review!' });
}));

export default router;
