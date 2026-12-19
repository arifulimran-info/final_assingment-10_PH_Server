import { Router } from 'express';
import { ObjectId } from 'mongodb';
import { col } from '../config/db.js';
import { authenticate, authorize } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { ApiError, asyncHandler, isOid, oid, userFilter } from '../utils/helpers.js';
import { PUBLIC_PACKAGE_FILTER } from '../utils/constants.js';
import { profileSchema } from '../validators/schemas.js';

const router = Router();
router.use(authenticate);

const PROFILE_FIELDS = {
  name: 1, email: 1, image: 1, role: 1, status: 1, phone: 1, address: 1, createdAt: 1,
  businessName: 1, businessDescription: 1, businessPhone: 1, businessAddress: 1, businessImage: 1,
};
const BUSINESS_KEYS = ['businessName', 'businessDescription', 'businessPhone', 'businessAddress', 'businessImage'];

/* ---------------- profile ---------------- */
router.get('/me', asyncHandler(async (req, res) => {
  const user = await col('user').findOne(userFilter(req.user.id), { projection: PROFILE_FIELDS });
  res.json({ success: true, data: { ...user, id: String(user._id) } });
}));

router.put('/me', validate(profileSchema), asyncHandler(async (req, res) => {
  const set = {};
  for (const [k, v] of Object.entries(req.body)) {
    if (v === undefined) continue;
    if (BUSINESS_KEYS.includes(k) && req.user.role !== 'manager') continue; // only managers own business info
    set[k] = v;
  }
  if (!Object.keys(set).length) throw new ApiError(400, 'Nothing to update');
  set.updatedAt = new Date();
  const user = await col('user').findOneAndUpdate(userFilter(req.user.id), { $set: set }, { returnDocument: 'after', projection: PROFILE_FIELDS });
  // keep denormalised names fresh on the manager's packages
  if (req.user.role === 'manager' && (set.name || set.businessName)) {
    await col('packages').updateMany({ managerId: req.user.id }, { $set: { managerName: user.name, businessName: user.businessName || user.name } });
  }
  res.json({ success: true, message: 'Profile updated successfully', data: { ...user, id: String(user._id) } });
}));

/* ---------------- notifications ---------------- */
router.get('/notifications', asyncHandler(async (req, res) => {
  const filter = { userId: req.user.id };
  const [data, unread] = await Promise.all([
    col('notifications').find(filter).sort({ createdAt: -1 }).limit(Math.min(Number(req.query.limit) || 30, 100)).toArray(),
    col('notifications').countDocuments({ ...filter, read: false }),
  ]);
  res.json({ success: true, data, unread });
}));

router.patch('/notifications/read-all', asyncHandler(async (req, res) => {
  await col('notifications').updateMany({ userId: req.user.id, read: false }, { $set: { read: true } });
  res.json({ success: true, message: 'All notifications marked as read' });
}));

router.patch('/notifications/:id/read', asyncHandler(async (req, res) => {
  await col('notifications').updateOne({ _id: oid(req.params.id), userId: req.user.id }, { $set: { read: true } });
  res.json({ success: true });
}));

/* ---------------- wishlist (customers) ---------------- */
router.get('/wishlist', authorize('customer'), asyncHandler(async (req, res) => {
  const items = await col('wishlist').find({ userId: req.user.id }).sort({ createdAt: -1 }).toArray();
  const ids = items.filter((i) => isOid(i.packageId)).map((i) => new ObjectId(i.packageId));
  const packages = ids.length
    ? await col('packages').find({ _id: { $in: ids }, ...PUBLIC_PACKAGE_FILTER }).project({ description: 0, menuItems: 0, images: 0 }).toArray()
    : [];
  res.json({ success: true, data: packages, ids: items.map((i) => i.packageId) });
}));

router.post('/wishlist/:packageId', authorize('customer'), asyncHandler(async (req, res) => {
  const packageId = String(oid(req.params.packageId, 'package id'));
  const exists = await col('packages').findOne({ _id: new ObjectId(packageId), ...PUBLIC_PACKAGE_FILTER }, { projection: { _id: 1 } });
  if (!exists) throw new ApiError(404, 'Package not found');
  const del = await col('wishlist').deleteOne({ userId: req.user.id, packageId });
  if (del.deletedCount) return res.json({ success: true, saved: false, message: 'Removed from wishlist' });
  await col('wishlist').insertOne({ userId: req.user.id, packageId, createdAt: new Date() });
  res.status(201).json({ success: true, saved: true, message: 'Saved to wishlist' });
}));

export default router;
