import { PAYABLE_STATES } from '../utils/constants.js';

export function decorateBooking(b) {
  if (!b) return b;
  const awaitingPayment = b.status === 'Completed' && PAYABLE_STATES.includes(b.paymentStatus);
  return {
    ...b,
    id: String(b._id),
    awaitingPayment,
    canPay: awaitingPayment,
    canCancel: b.status === 'Pending',
  };
}

/** Parse YYYY-MM-DD to a UTC-midnight Date, or null if it isn't a real calendar date. */
export function parseEventDate(str) {
  const d = new Date(`${str}T00:00:00.000Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== str) return null;
  return d;
}

export const todayUTC = () => {
  const n = new Date();
  return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate()));
};
