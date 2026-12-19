import Stripe from 'stripe';
import { env } from '../config/env.js';
import { ApiError } from '../utils/helpers.js';

let stripe;
export function getStripe() {
  if (!env.STRIPE_SECRET_KEY) throw new ApiError(503, 'Online payment is not configured on the server.');
  return (stripe ??= new Stripe(env.STRIPE_SECRET_KEY));
}
