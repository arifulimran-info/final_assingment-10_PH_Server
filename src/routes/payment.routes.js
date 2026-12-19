import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { col } from '../config/db.js';
import { env } from '../config/env.js';
import { authenticate, authorize } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { ApiError, asyncHandler, oid, pageMeta, timelineEntry } from '../utils/helpers.js';
import { ROLES } from '../utils/constants.js';
import { getStripe } from '../services/stripe.js';
import { syncCheckoutSession } from '../services/payment.js';
import { pagingFields } from '../validators/schemas.js';

const router = Router();

/** Stripe webhook (raw body is mounted in app.js). Uses the same verified, idempotent sync. */
export const webhookHandler = asyncHandler(async (req, res) => {
  if (!env.STRIPE_WEBHOOK_SECRET) throw new ApiError(501, 'Webhook is not configured');
  let event;
  try {
    event = getStripe().webhooks.constructEvent(req.body, req.headers['stripe-signature'], env.STRIPE_WEBHOOK_SECRET);
  } catch (e) {
    throw new ApiError(400, `Webhook signature verification failed: ${e.message}`);
  }
  if (['checkout.session.completed', 'checkout.session.async_payment_succeeded', 'checkout.session.expired'].includes(event.type)) {
    await syncCheckoutSession(event.data.object.id).catch((e) => console.error('[webhook]', e.message));
  }
  res.json({ received: true });
});

router.use(authenticate);

/* ---- start checkout: ONLY for Completed bookings, amount comes from the booking stored on the server ---- */
router.post('/checkout', authorize(ROLES.CUSTOMER), validate(z.object({ bookingId: z.string() })), asyncHandler(async (req, res) => {
  const bookings = col('bookings');
  const transactions = col('transactions');
  const booking = await bookings.findOne({ _id: oid(req.body.bookingId, 'booking id'), customerId: req.user.id });
  if (!booking) throw new ApiError(404, 'Booking not found');
  if (booking.status !== 'Completed') throw new ApiError(400, 'Payment is available only after the Catering Manager marks the event as Completed');
  if (['Paid', 'Refunded'].includes(booking.paymentStatus)) throw new ApiError(409, 'This booking has already been paid');
  const bid = String(booking._id);
  if (await transactions.findOne({ bookingId: bid, status: 'Paid' })) throw new ApiError(409, 'This booking has already been paid');

  // settle / expire any older open checkout sessions so a customer can never pay twice
  const stripe = getStripe();
  const open = await transactions.find({ bookingId: bid, status: 'Pending' }).toArray();
  for (const old of open) {
    const r = await syncCheckoutSession(old.stripeSessionId).catch(() => null);
    if (r?.status === 'Paid') throw new ApiError(409, 'This booking has already been paid');
    if (r?.status === 'Pending') {
      await stripe.checkout.sessions.expire(old.stripeSessionId).catch(() => {});
      await transactions.updateOne({ _id: old._id, status: 'Pending' }, { $set: { status: 'Failed', failureReason: 'Superseded by a new checkout', updatedAt: new Date() } });
    }
  }

  const transactionId = `TXN-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const currency = env.STRIPE_CURRENCY;
  const session = await stripe.checkout.sessions.create({
    mode: 'payment',
    payment_method_types: ['card'],
    customer_email: req.user.email,
    line_items: [{
      quantity: 1,
      price_data: {
        currency,
        unit_amount: Math.round(booking.totalAmount * 100),
        product_data: {
          name: `${booking.packageSnapshot.name} - catering for ${booking.guests} guests`,
          description: `Booking ${booking.bookingCode} | ${booking.pricePerPerson} x ${booking.guests} guests`,
        },
      },
    }],
    metadata: { bookingId: bid, transactionId, customerId: req.user.id },
    success_url: `${env.CLIENT_URL}/dashboard/customer/payment/success?session_id={CHECKOUT_SESSION_ID}&booking=${bid}`,
    cancel_url: `${env.CLIENT_URL}/dashboard/customer/payment/cancel?booking=${bid}&txn=${transactionId}`,
  });

  const now = new Date();
  await transactions.insertOne({
    transactionId, bookingId: bid, bookingCode: booking.bookingCode,
    customerId: booking.customerId, customerName: booking.customerName, customerEmail: booking.customerEmail,
    managerId: booking.managerId, managerName: booking.managerName, businessName: booking.businessName,
    packageName: booking.packageSnapshot.name, amount: booking.totalAmount, currency,
    method: 'Card', gateway: 'Stripe', stripeSessionId: session.id, status: 'Pending',
    createdAt: now, updatedAt: now,
  });
  await bookings.updateOne({ _id: booking._id }, { $set: { paymentStatus: 'Pending', updatedAt: now } });
  res.status(201).json({ success: true, data: { url: session.url, sessionId: session.id, transactionId } });
}));

/* ---- verify after redirect (server asks Stripe - never trusts the browser) ---- */
router.post('/verify', authorize(ROLES.CUSTOMER), validate(z.object({ sessionId: z.string().min(5) })), asyncHandler(async (req, res) => {
  const { status, transaction } = await syncCheckoutSession(req.body.sessionId, { userId: req.user.id });
  res.json({
    success: status === 'Paid',
    status,
    message: status === 'Paid' ? 'Payment verified successfully' : status === 'Pending' ? 'Payment is still being processed' : `Payment ${status.toLowerCase()}`,
    data: transaction,
  });
}));

/* ---- customer returned from the cancel URL ---- */
router.post('/cancel', authorize(ROLES.CUSTOMER), validate(z.object({ transactionId: z.string().min(5) })), asyncHandler(async (req, res) => {
  const tx = await col('transactions').findOne({ transactionId: req.body.transactionId, customerId: req.user.id });
  if (!tx) throw new ApiError(404, 'Transaction not found');
  const r = await syncCheckoutSession(tx.stripeSessionId, { userId: req.user.id }).catch(() => null);
  if (r?.status === 'Paid') return res.json({ success: true, status: 'Paid', message: 'Payment was already completed' });
  await getStripe().checkout.sessions.expire(tx.stripeSessionId).catch(() => {});
  await col('transactions').updateOne({ _id: tx._id, status: 'Pending' }, { $set: { status: 'Failed', failureReason: 'Cancelled by customer', updatedAt: new Date() } });
  await col('bookings').updateOne({ _id: oid(tx.bookingId), paymentStatus: { $in: ['Pending', 'Awaiting Payment'] } }, {
    $set: { paymentStatus: 'Failed', updatedAt: new Date() },
    $push: { timeline: timelineEntry('Completed', 'customer', 'Payment cancelled - can be retried') },
  });
  res.json({ success: true, status: 'Failed', message: 'Payment was cancelled. You can try again anytime.' });
}));

/* ---- customer payment history ---- */
router.get('/my', authorize(ROLES.CUSTOMER), validate(z.object({ ...pagingFields, status: z.string().optional() }), 'query'), asyncHandler(async (req, res) => {
  const { page, limit, status } = req.validQuery;
  const filter = { customerId: req.user.id, ...(status ? { status } : {}) };
  const [total, data] = await Promise.all([
    col('transactions').countDocuments(filter),
    col('transactions').find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).toArray(),
  ]);
  res.json({ success: true, data, pagination: pageMeta(total, page, limit) });
}));

export default router;
