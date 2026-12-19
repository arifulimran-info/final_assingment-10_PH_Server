import { MongoClient, ServerApiVersion } from 'mongodb';
import { env } from './env.js';
import { DEFAULT_CATEGORIES } from '../utils/constants.js';

// Cache the connection on globalThis so serverless (Vercel) invocations reuse it.
const cache = (globalThis.__caterproMongo ??= { client: null, db: null, promise: null });

async function ensureIndexes(db) {
  const make = async (name, specs) => {
    for (const [keys, options] of specs) {
      try {
        await db.collection(name).createIndex(keys, options);
      } catch (e) {
        console.warn(`[index] ${name}`, e.message);
      }
    }
  };
  await Promise.all([
    make('packages', [
      [{ managerId: 1, isDeleted: 1 }, {}],
      [{ visibility: 1, status: 1, pricePerPerson: 1 }, {}],
      [{ category: 1 }, {}],
      [{ createdAt: -1 }, {}],
    ]),
    make('bookings', [
      [{ customerId: 1, createdAt: -1 }, {}],
      [{ managerId: 1, status: 1, eventDate: 1 }, {}],
      [{ bookingCode: 1 }, { unique: true }],
      [{ packageId: 1 }, {}],
      [{ status: 1, paymentStatus: 1 }, {}],
    ]),
    make('transactions', [
      [{ transactionId: 1 }, { unique: true }],
      [{ stripeSessionId: 1 }, {}],
      [{ customerId: 1, createdAt: -1 }, {}],
      [{ managerId: 1, createdAt: -1 }, {}],
      // guarantees only ONE successful payment per booking, even under race conditions
      [{ bookingId: 1 }, { unique: true, partialFilterExpression: { status: 'Paid' } }],
    ]),
    make('reviews', [[{ bookingId: 1 }, { unique: true }], [{ packageId: 1, createdAt: -1 }, {}]]),
    make('wishlist', [[{ userId: 1, packageId: 1 }, { unique: true }]]),
    make('notifications', [[{ userId: 1, createdAt: -1 }, {}]]),
    make('categories', [[{ slug: 1 }, { unique: true }]]),
    make('newsletter', [[{ email: 1 }, { unique: true }]]),
  ]);
}

export const slugify = (s) =>
  String(s).toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

async function seedCategories(db) {
  const count = await db.collection('categories').estimatedDocumentCount();
  if (count > 0) return;
  const now = new Date();
  await db.collection('categories').insertMany(
    DEFAULT_CATEGORIES.map((c) => ({ ...c, slug: slugify(c.name), createdAt: now, updatedAt: now }))
  ).catch(() => {});
}

export async function connectDB() {
  if (cache.db) return cache.db;
  if (!env.MONGODB_URI) throw new Error('MONGODB_URI is not configured');
  if (!cache.promise) {
    const client = new MongoClient(env.MONGODB_URI, {
      serverApi: { version: ServerApiVersion.v1, strict: false, deprecationErrors: false },
      maxPoolSize: 10,
    });
    cache.promise = client
      .connect()
      .then(async (c) => {
        const db = env.DB_NAME ? c.db(env.DB_NAME) : c.db();
        await ensureIndexes(db);
        await seedCategories(db);
        cache.client = c;
        cache.db = db;
        return db;
      })
      .catch((err) => {
        cache.promise = null;
        throw err;
      });
  }
  return cache.promise;
}

export const getDb = () => {
  if (!cache.db) throw new Error('Database is not connected yet');
  return cache.db;
};
export const col = (name) => getDb().collection(name);
