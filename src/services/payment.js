import { col } from '../config/db.js';
import { getStripe } from './stripe.js';
import { ApiError, notify, oid, timelineEntry } from '../utils/helpers.js';

async function markFailed(tx, reason) {
  await col('transactions').updateOne({ _id: tx._id, status: 'Pending' }, { $set: { status: 'Failed', failureReason: reason, updatedAt: new Date() } });
  await col('bookings').updateOne(
    { _id: oid(tx.bookingId), paymentStatus: { $in: ['Pending', 'Awaiting Payment'] } },
    { $set: { paymentStatus: 'Failed', updatedAt: new Date() } }
  );
}

/**
 * Server-side payment verification. The ONLY place that can turn a payment into "Paid".
 * Safe to call repeatedly (verify endpoint + webhook) - it is idempotent.
 */
export async function syncCheckoutSession(sessionId, { userId } = {}) {
  const transactions = col('transactions');
  const tx = await transactions.findOne({ stripeSessionId: sessionId });
  if (!tx) throw new ApiError(404, 'Transaction not found');
  if (userId && tx.customerId !== userId) throw new ApiError(403, 'You cannot access this transaction');
  if (tx.status === 'Paid') return { status: 'Paid', transaction: tx };
  if (tx.status === 'Refunded') return { status: 'Refunded', transaction: tx };

  const stripe = getStripe();
  const session = await stripe.checkout.sessions.retrieve(sessionId, { expand: ['payment_intent.payment_method'] });

  if (session.payment_status === 'paid') {
    const expected = Math.round(tx.amount * 100);
    if (session.amount_total !== expected || session.currency !== tx.currency || session.metadata?.transactionId !== tx.transactionId) {
      await markFailed(tx, 'Payment verification failed: amount or currency mismatch');
      throw new ApiError(400, 'Payment verification failed. The paid amount does not match the booking amount.');
    }
    const pi = session.payment_intent && typeof session.payment_intent === 'object' ? session.payment_intent : null;
    const card = pi?.payment_method?.card;
    const now = new Date();
    try {
      const updated = await transactions.findOneAndUpdate(
        { _id: tx._id, status: { $ne: 'Paid' } },
        {
          $set: {
            status: 'Paid',
            paidAt: now,
            updatedAt: now,
            failureReason: null,
            paymentIntentId: pi?.id || (typeof session.payment_intent === 'string' ? session.payment_intent : null),
            method: card ? `Card (${(card.brand || '').toUpperCase()} •••• ${card.last4})` : 'Card',
          },
        },
        { returnDocument: 'after' }
      );
      if (!updated) {
        return { status: 'Paid', transaction: await transactions.findOne({ _id: tx._id }) };
      }
      await col('bookings').updateOne(
        { _id: oid(tx.bookingId) },
        {
          $set: { paymentStatus: 'Paid', paidAt: now, transactionId: tx.transactionId, updatedAt: now },
          $push: { timeline: timelineEntry('Paid', 'system', `Payment ${tx.transactionId} verified`) },
        }
      );
      await Promise.all([
        notify(tx.customerId, {
          title: 'Payment successful',
          message: `Your payment of ${tx.amount.toLocaleString()} ${tx.currency.toUpperCase()} for ${tx.packageName} was received. Thank you!`,
          type: 'payment',
          bookingId: tx.bookingId,
          link: `/dashboard/customer/bookings/${tx.bookingId}`,
        }),
        notify(tx.managerId, {
          title: 'Payment received',
          message: `${tx.customerName} paid ${tx.amount.toLocaleString()} ${tx.currency.toUpperCase()} for ${tx.packageName}.`,
          type: 'payment',
          bookingId: tx.bookingId,
          link: `/dashboard/manager/payments`,
        }),
      ]);
      return { status: 'Paid', transaction: updated };
    } catch (err) {
      if (err?.code === 11000) {
        // Another payment for this booking already succeeded -> refund this duplicate charge.
        await transactions.updateOne({ _id: tx._id }, { $set: { status: 'Failed', failureReason: 'Duplicate payment (auto-refunded)', updatedAt: new Date() } });
        const piId = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id;
        if (piId) await stripe.refunds.create({ payment_intent: piId }).catch((e) => console.error('[refund]', e.message));
        throw new ApiError(409, 'This booking has already been paid. The duplicate charge will be refunded.');
      }
      throw err;
    }
  }

  if (session.status === 'expired') {
    await markFailed(tx, 'Checkout session expired');
    return { status: 'Failed', transaction: await transactions.findOne({ _id: tx._id }) };
  }
  return { status: 'Pending', transaction: tx };
}
