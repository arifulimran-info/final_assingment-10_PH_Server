import { Router } from 'express';
import { z } from 'zod';
import { rateLimit } from 'express-rate-limit';
import { col } from '../config/db.js';
import { validate } from '../middleware/validate.js';
import { ApiError, asyncHandler, escapeRegex, oid, pageMeta } from '../utils/helpers.js';
import { PUBLIC_PACKAGE_FILTER } from '../utils/constants.js';
import { contactSchema, newsletterSchema, pagingFields } from '../validators/schemas.js';

const router = Router();
const formLimiter = rateLimit({ windowMs: 60_000, limit: 10, standardHeaders: true, legacyHeaders: false, message: { success: false, message: 'Too many requests. Please try again in a minute.' } });

/* ---------------- categories ---------------- */
router.get('/categories', asyncHandler(async (_req, res) => {
  const [cats, counts] = await Promise.all([
    col('categories').find().sort({ name: 1 }).toArray(),
    col('packages').aggregate([{ $match: PUBLIC_PACKAGE_FILTER }, { $group: { _id: '$category', count: { $sum: 1 } } }]).toArray(),
  ]);
  const map = Object.fromEntries(counts.map((c) => [c._id, c.count]));
  res.json({ success: true, data: cats.map((c) => ({ ...c, packageCount: map[c.name] || 0 })) });
}));

/* ---------------- packages (Challenge 1: server-side search / filter / sort / pagination) ---------------- */
const listQuery = z.object({
  search: z.string().trim().max(100).optional(),
  category: z.string().trim().max(80).optional(),
  minPrice: z.coerce.number().min(0).optional(),
  maxPrice: z.coerce.number().min(0).optional(),
  sort: z.enum(['price_asc', 'price_desc', 'newest']).optional().default('newest'),
  ...pagingFields,
  limit: z.coerce.number().int().min(1).max(48).optional().default(9),
});

const SORTS = {
  price_asc: { pricePerPerson: 1, _id: 1 },
  price_desc: { pricePerPerson: -1, _id: 1 },
  newest: { createdAt: -1, _id: 1 },
};
const CARD_PROJECTION = { description: 0, menuItems: 0, additionalInfo: 0, images: 0 };

router.get('/packages', validate(listQuery, 'query'), asyncHandler(async (req, res) => {
  const { search, category, minPrice, maxPrice, sort, page, limit } = req.validQuery;
  const filter = { ...PUBLIC_PACKAGE_FILTER };
  if (search) filter.name = { $regex: escapeRegex(search), $options: 'i' };
  if (category) filter.category = category;
  if (minPrice != null || maxPrice != null) {
    filter.pricePerPerson = {};
    if (minPrice != null) filter.pricePerPerson.$gte = minPrice;
    if (maxPrice != null) filter.pricePerPerson.$lte = maxPrice;
  }
  const [total, data] = await Promise.all([
    col('packages').countDocuments(filter),
    col('packages').find(filter).project(CARD_PROJECTION).sort(SORTS[sort]).skip((page - 1) * limit).limit(limit).toArray(),
  ]);
  res.json({ success: true, data, pagination: pageMeta(total, page, limit) });
}));

router.get('/packages/meta', asyncHandler(async (_req, res) => {
  const [r] = await col('packages').aggregate([
    { $match: PUBLIC_PACKAGE_FILTER },
    { $group: { _id: null, minPrice: { $min: '$pricePerPerson' }, maxPrice: { $max: '$pricePerPerson' }, total: { $sum: 1 } } },
  ]).toArray();
  res.json({ success: true, data: { minPrice: r?.minPrice || 0, maxPrice: r?.maxPrice || 0, total: r?.total || 0 } });
}));

router.get('/packages/featured', asyncHandler(async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 6, 12);
  const data = await col('packages').find(PUBLIC_PACKAGE_FILTER).project(CARD_PROJECTION)
    .sort({ featured: -1, ratingAvg: -1, createdAt: -1 }).limit(limit).toArray();
  res.json({ success: true, data });
}));

router.get('/packages/:id', asyncHandler(async (req, res) => {
  const pkg = await col('packages').findOne({ _id: oid(req.params.id, 'package id'), ...PUBLIC_PACKAGE_FILTER });
  if (!pkg) throw new ApiError(404, 'Catering package not found or no longer available');
  const [manager, reviews, related] = await Promise.all([
    col('user').findOne({ $or: [{ id: pkg.managerId }, { _id: oidSafe(pkg.managerId) }] }),
    col('reviews').find({ packageId: String(pkg._id) }).sort({ createdAt: -1 }).limit(6).toArray(),
    col('packages').find({ ...PUBLIC_PACKAGE_FILTER, category: pkg.category, _id: { $ne: pkg._id } }).project(CARD_PROJECTION).limit(3).toArray(),
  ]);
  res.json({
    success: true,
    data: {
      ...pkg,
      manager: manager
        ? {
            id: String(manager._id),
            name: manager.name,
            businessName: manager.businessName || manager.name,
            businessDescription: manager.businessDescription || '',
            businessImage: manager.businessImage || manager.image || '',
            businessPhone: manager.businessPhone || '',
            businessAddress: manager.businessAddress || '',
          }
        : null,
      reviews,
      related,
    },
  });
}));

function oidSafe(v) {
  try { return oid(v); } catch { return null; }
}

router.get('/packages/:id/reviews', validate(z.object({ ...pagingFields, limit: z.coerce.number().int().min(1).max(50).optional().default(10) }), 'query'), asyncHandler(async (req, res) => {
  const { page, limit } = req.validQuery;
  const filter = { packageId: String(oid(req.params.id, 'package id')) };
  const [total, data] = await Promise.all([
    col('reviews').countDocuments(filter),
    col('reviews').find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).toArray(),
  ]);
  res.json({ success: true, data, pagination: pageMeta(total, page, limit) });
}));

/* ---------------- testimonials ---------------- */
router.get('/reviews', asyncHandler(async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 6, 20);
  const data = await col('reviews').find({ rating: { $gte: 4 } }).sort({ createdAt: -1 }).limit(limit).toArray();
  res.json({ success: true, data });
}));

/* ---------------- public stats for the landing page ---------------- */
router.get('/stats/public', asyncHandler(async (_req, res) => {
  const [packages, managers, customers, completedEvents] = await Promise.all([
    col('packages').countDocuments(PUBLIC_PACKAGE_FILTER),
    col('user').countDocuments({ role: 'manager', status: { $ne: 'inactive' } }),
    col('user').countDocuments({ role: { $nin: ['manager', 'admin'] } }),
    col('bookings').countDocuments({ status: 'Completed' }),
  ]);
  res.json({ success: true, data: { packages, managers, customers, completedEvents } });
}));

/* ---------------- contact + newsletter ---------------- */
router.post('/contact', formLimiter, validate(contactSchema), asyncHandler(async (req, res) => {
  await col('messages').insertOne({ ...req.body, read: false, createdAt: new Date() });
  res.status(201).json({ success: true, message: 'Thanks for reaching out! We will get back to you soon.' });
}));

router.post('/newsletter', formLimiter, validate(newsletterSchema), asyncHandler(async (req, res) => {
  const r = await col('newsletter').updateOne({ email: req.body.email }, { $setOnInsert: { email: req.body.email, createdAt: new Date() } }, { upsert: true });
  res.status(r.upsertedCount ? 201 : 200).json({ success: true, message: r.upsertedCount ? 'You are subscribed to our newsletter!' : 'You are already subscribed.' });
}));

export default router;
