import { col } from '../config/db.js';
import { PAYABLE_STATES } from '../utils/constants.js';

const sinceMonths = (months) => {
  const n = new Date();
  return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth() - (months - 1), 1));
};

export function fillMonths(rows, keys, months = 12) {
  const map = new Map(rows.map((r) => [r._id, r]));
  const out = [];
  const now = new Date();
  for (let i = months - 1; i >= 0; i -= 1) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    const key = d.toISOString().slice(0, 7);
    const row = map.get(key) || {};
    const item = { month: key, label: d.toLocaleString('en-US', { month: 'short', year: '2-digit', timeZone: 'UTC' }) };
    for (const k of keys) item[k] = row[k] || 0;
    out.push(item);
  }
  return out;
}

const cnt = (cond) => ({ $sum: { $cond: [cond, 1, 0] } });
const awaiting = { $and: [{ $eq: ['$status', 'Completed'] }, { $in: ['$paymentStatus', PAYABLE_STATES] }] };

/** Aggregation pipeline ($facet) over bookings: totals, status distribution, popular packages, monthly bookings. */
export async function bookingStats(match = {}) {
  const [r] = await col('bookings')
    .aggregate([
      { $match: match },
      {
        $facet: {
          totals: [
            {
              $group: {
                _id: null,
                total: { $sum: 1 },
                pending: cnt({ $eq: ['$status', 'Pending'] }),
                confirmed: cnt({ $in: ['$status', ['Confirmed', 'Preparation', 'In Progress']] }),
                completed: cnt({ $eq: ['$status', 'Completed'] }),
                rejected: cnt({ $eq: ['$status', 'Rejected'] }),
                cancelled: cnt({ $eq: ['$status', 'Cancelled'] }),
                accepted: cnt({ $in: ['$status', ['Confirmed', 'Preparation', 'In Progress', 'Completed']] }),
                awaitingPaymentCount: cnt(awaiting),
                awaitingPaymentAmount: { $sum: { $cond: [awaiting, '$totalAmount', 0] } },
              },
            },
          ],
          statusDistribution: [{ $group: { _id: '$status', count: { $sum: 1 } } }, { $sort: { count: -1 } }],
          popularPackages: [
            { $match: { status: { $nin: ['Rejected', 'Cancelled'] } } },
            {
              $group: {
                _id: '$packageId',
                name: { $first: '$packageSnapshot.name' },
                image: { $first: '$packageSnapshot.image' },
                category: { $first: '$packageSnapshot.category' },
                bookings: { $sum: 1 },
                guests: { $sum: '$guests' },
                revenue: { $sum: { $cond: [{ $eq: ['$paymentStatus', 'Paid'] }, '$totalAmount', 0] } },
              },
            },
            { $sort: { bookings: -1, guests: -1 } },
            { $limit: 5 },
          ],
          monthlyBookings: [
            { $match: { createdAt: { $gte: sinceMonths(12) } } },
            { $group: { _id: { $dateToString: { format: '%Y-%m', date: '$createdAt' } }, bookings: { $sum: 1 } } },
          ],
        },
      },
    ])
    .toArray();

  const t = r.totals[0] || {};
  return {
    totals: {
      total: t.total || 0,
      pending: t.pending || 0,
      confirmed: t.confirmed || 0,
      completed: t.completed || 0,
      rejected: t.rejected || 0,
      cancelled: t.cancelled || 0,
      accepted: t.accepted || 0,
      awaitingPaymentCount: t.awaitingPaymentCount || 0,
      awaitingPaymentAmount: t.awaitingPaymentAmount || 0,
    },
    statusDistribution: r.statusDistribution.map((s) => ({ status: s._id, count: s.count })),
    popularPackages: r.popularPackages.map((p) => ({ packageId: p._id, ...p, _id: undefined })),
    monthlyBookings: fillMonths(r.monthlyBookings, ['bookings']),
  };
}

/** Aggregation pipeline ($facet) over transactions: revenue, monthly revenue, status breakdown. */
export async function paymentStats(match = {}) {
  const [r] = await col('transactions')
    .aggregate([
      { $match: match },
      {
        $facet: {
          totals: [{ $match: { status: 'Paid' } }, { $group: { _id: null, revenue: { $sum: '$amount' }, count: { $sum: 1 } } }],
          monthly: [
            { $match: { status: 'Paid', paidAt: { $gte: sinceMonths(12) } } },
            {
              $group: {
                _id: { $dateToString: { format: '%Y-%m', date: '$paidAt' } },
                revenue: { $sum: '$amount' },
                transactions: { $sum: 1 },
              },
            },
          ],
          byStatus: [{ $group: { _id: '$status', count: { $sum: 1 }, amount: { $sum: '$amount' } } }],
        },
      },
    ])
    .toArray();
  const t = r.totals[0] || {};
  return {
    totalRevenue: t.revenue || 0,
    successfulTransactions: t.count || 0,
    monthlyRevenue: fillMonths(r.monthly, ['revenue', 'transactions']),
    byStatus: r.byStatus.map((s) => ({ status: s._id, count: s.count, amount: s.amount })),
  };
}

export const awaitingPayments = (match = {}, limit = 10) =>
  col('bookings')
    .find({ ...match, status: 'Completed', paymentStatus: { $in: PAYABLE_STATES } })
    .sort({ completedAt: -1 })
    .limit(limit)
    .toArray();

/** Total bookings (and revenue) per catering manager - admin analytics. */
export async function bookingsPerManager(limit = 10) {
  const rows = await col('bookings')
    .aggregate([
      {
        $group: {
          _id: '$managerId',
          managerName: { $first: '$managerName' },
          businessName: { $first: '$businessName' },
          totalBookings: { $sum: 1 },
          completed: cnt({ $eq: ['$status', 'Completed'] }),
          revenue: { $sum: { $cond: [{ $eq: ['$paymentStatus', 'Paid'] }, '$totalAmount', 0] } },
        },
      },
      { $sort: { totalBookings: -1 } },
      { $limit: limit },
    ])
    .toArray();
  return rows.map((r) => ({ managerId: r._id, ...r, _id: undefined }));
}
