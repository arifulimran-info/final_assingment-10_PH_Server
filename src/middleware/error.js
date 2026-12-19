import { env } from '../config/env.js';

export const notFound = (req, res) =>
  res.status(404).json({ success: false, message: `Route not found: ${req.method} ${req.originalUrl}` });

// eslint-disable-next-line no-unused-vars
export const errorHandler = (err, req, res, next) => {
  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ success: false, message: 'Malformed JSON body' });
  }
  if (err?.code === 11000) {
    return res.status(409).json({ success: false, message: 'A record with the same unique value already exists' });
  }
  const status = err.status || 500;
  if (status >= 500) console.error('[error]', err);
  res.status(status).json({
    success: false,
    message: status >= 500 && env.IS_PROD ? 'Something went wrong on the server. Please try again.' : err.message,
    ...(err.errors ? { errors: err.errors } : {}),
  });
};
