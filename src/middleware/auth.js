import { createRemoteJWKSet, jwtVerify } from 'jose';
import { env } from '../config/env.js';
import { col } from '../config/db.js';
import { ApiError, asyncHandler, userFilter } from '../utils/helpers.js';

let jwks;
const getJwks = () =>
  (jwks ??= createRemoteJWKSet(new URL(env.AUTH_JWKS_URL), {
    timeoutDuration: 8000,
    cooldownDuration: 15000,
    cacheMaxAge: 10 * 60 * 1000,
  }));

/** Verify a "Bearer <jwt>" header against BetterAuth's JWKS and return the JWT payload. */
export async function verifyBearer(header = '') {
  const [scheme, token] = String(header).split(' ');
  if (scheme?.toLowerCase() !== 'bearer' || !token) {
    throw new ApiError(401, 'Authentication required. Please log in.');
  }
  try {
    const { payload } = await jwtVerify(token, getJwks(), {
      issuer: env.JWT_ISSUER || undefined,
      audience: env.JWT_AUDIENCE || undefined,
    });
    return payload;
  } catch (err) {
    if (err?.code === 'ERR_JWT_EXPIRED') throw new ApiError(401, 'Your session has expired. Please log in again.');
    const msg = String(err?.message || '');
    if (err?.name === 'JWKSTimeout' || err instanceof TypeError || /JSON Web Key Set/i.test(msg)) {
      throw new ApiError(503, 'Authentication service is unreachable. Please try again shortly.');
    }
    throw new ApiError(401, 'Invalid authentication token.');
  }
}

/** Verifies the JWT, then loads the CURRENT role/status from the database (never trust the token for role). */
export const authenticate = asyncHandler(async (req, _res, next) => {
  const payload = await verifyBearer(req.headers.authorization);
  const sub = payload.sub || payload.id;
  const doc = sub ? await col('user').findOne(userFilter(sub)) : null;
  if (!doc) throw new ApiError(401, 'Account not found. Please log in again.');
  if (doc.status === 'inactive' || doc.banned) {
    throw new ApiError(403, 'Your account has been deactivated. Please contact support.');
  }
  req.user = {
    id: String(doc._id),
    name: doc.name,
    email: doc.email,
    image: doc.image || '',
    role: doc.role || 'customer',
    status: doc.status || 'active',
  };
  next();
});

export const authorize =
  (...roles) =>
  (req, _res, next) => {
    if (!req.user) return next(new ApiError(401, 'Authentication required.'));
    if (!roles.includes(req.user.role)) {
      return next(new ApiError(403, 'You do not have permission to access this resource.'));
    }
    next();
  };
