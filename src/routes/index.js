import { Router } from 'express';
import publicRoutes from './public.routes.js';
import accountRoutes from './account.routes.js';
import bookingRoutes from './booking.routes.js';
import paymentRoutes from './payment.routes.js';
import managerRoutes from './manager.routes.js';
import adminRoutes from './admin.routes.js';
import aiRoutes from './ai.routes.js';

const router = Router();
router.use('/', publicRoutes);
router.use('/', accountRoutes); // /me, /notifications, /wishlist (all authenticated)
router.use('/bookings', bookingRoutes);
router.use('/payments', paymentRoutes);
router.use('/manager', managerRoutes);
router.use('/admin', adminRoutes);
router.use('/ai', aiRoutes);

export default router;
