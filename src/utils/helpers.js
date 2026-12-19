import crypto from 'node:crypto';
import { ObjectId } from 'mongodb';
import { col } from '../config/db.js';

export class ApiError extends Error {
  constructor(status, message, errors) {
    super(message);
    this.status = status;
    this.errors = errors;
  }
}

export const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const OID = /^[a-f\d]{24}$/i;
export const isOid = (v) => OID.test(String(v));
export const oid = (v, label = 'id') => {
  if (!isOid(v)) throw new ApiError(400, `Invalid ${label}`);
  return new ObjectId(String(v));
};

// BetterAuth (MongoDB adapter) stores users in the "user" collection.
export const userFilter = (id) => {
  const s = String(id);
  const or = [{ id: s }, { _id: s }];
  if (isOid(s)) or.push({ _id: new ObjectId(s) });
  return { $or: or };
};

export const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
export const pageMeta = (total, page, limit) => ({ total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) });
export const code = (prefix, bytes = 3) => `${prefix}-${crypto.randomBytes(bytes).toString('hex').toUpperCase()}`;
export const withId = (d) => (d ? { ...d, id: String(d._id) } : d);

export async function notify(userId, { title, message, type = 'info', bookingId = null, link = null }) {
  try {
    await col('notifications').insertOne({
      userId: String(userId),
      title,
      message,
      type,
      bookingId: bookingId ? String(bookingId) : null,
      link,
      read: false,
      createdAt: new Date(),
    });
  } catch (e) {
    console.error('[notify] failed', e.message);
  }
}

export async function notifyAdmins(payload) {
  const admins = await col('user').find({ role: 'admin' }).project({ _id: 1 }).limit(20).toArray();
  await Promise.all(admins.map((a) => notify(String(a._id), payload)));
}

export const timelineEntry = (status, by, note = '') => ({ status, by, note, at: new Date() });
