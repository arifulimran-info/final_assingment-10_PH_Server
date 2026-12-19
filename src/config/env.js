import 'dotenv/config';

const clean = (v) => (v || '').trim().replace(/\/+$/, '');

const CLIENT_URL = clean(process.env.CLIENT_URL) || 'http://localhost:3000';
const AUTH_URL = clean(process.env.BETTER_AUTH_URL) || CLIENT_URL;

export const env = {
  NODE_ENV: process.env.NODE_ENV || 'development',
  IS_PROD: process.env.NODE_ENV === 'production' || !!process.env.VERCEL,
  PORT: Number(process.env.PORT) || 5000,

  MONGODB_URI: process.env.MONGODB_URI,
  DB_NAME: (process.env.DB_NAME || '').trim(),

  CLIENT_URL,
  // comma separated list of allowed browser origins (CORS)
  CLIENT_URLS: (process.env.CLIENT_URLS || CLIENT_URL).split(',').map(clean).filter(Boolean),

  // BetterAuth runs inside the Next.js client. The API only verifies its JWTs.
  AUTH_URL,
  AUTH_JWKS_URL: clean(process.env.AUTH_JWKS_URL) || `${AUTH_URL}/api/auth/jwks`,
  JWT_ISSUER: clean(process.env.JWT_ISSUER) || AUTH_URL,
  JWT_AUDIENCE: clean(process.env.JWT_AUDIENCE) || AUTH_URL,

  STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY,
  STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET,
  STRIPE_CURRENCY: (process.env.STRIPE_CURRENCY || 'bdt').toLowerCase(),

  GEMINI_API_KEY: process.env.GEMINI_API_KEY,
  GEMINI_MODEL: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
};
