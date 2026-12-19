import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import { rateLimit } from 'express-rate-limit';
import { env } from './config/env.js';
import { connectDB } from './config/db.js';
import { ApiError } from './utils/helpers.js';
import { errorHandler, notFound } from './middleware/error.js';
import routes from './routes/index.js';
import { webhookHandler } from './routes/payment.routes.js';

const app = express();
app.set('trust proxy', 1);

app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use(
  cors({
    origin(origin, cb) {
      // no Origin header = server-to-server / curl / Stripe webhook
      if (!origin || env.CLIENT_URLS.includes(origin.replace(/\/+$/, ''))) return cb(null, true);
      return cb(null, false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    maxAge: 86400,
  })
);
if (!env.IS_PROD) app.use(morgan('dev'));

// Stripe needs the raw body to verify webhook signatures - must be registered BEFORE express.json()
app.post('/api/payments/webhook', express.raw({ type: 'application/json' }), async (req, res, next) => {
  try { await connectDB(); } catch { return next(new ApiError(503, 'Database connection failed')); }
  return webhookHandler(req, res, next);
});
app.use(express.json({ limit: '1mb' }));

app.get('/', (_req, res) => res.json({ success: true, name: 'CaterPro API', status: 'running', time: new Date().toISOString() }));
app.get('/health', (_req, res) => res.json({ ok: true }));

app.use('/api', rateLimit({ windowMs: 60_000, limit: 400, standardHeaders: true, legacyHeaders: false, message: { success: false, message: 'Too many requests. Please slow down.' } }));
app.use(async (_req, _res, next) => {
  try {
    await connectDB();
    next();
  } catch (e) {
    console.error('[db]', e.message);
    next(new ApiError(503, 'Database connection failed. Please try again shortly.'));
  }
});

app.use('/api', routes);
app.use(notFound);
app.use(errorHandler);

export default app;
