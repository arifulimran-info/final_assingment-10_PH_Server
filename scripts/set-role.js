// Usage: npm run set-role -- user@email.com admin|manager|customer
// Register the account from the website first, then promote it with this script.
import 'dotenv/config';
import { MongoClient } from 'mongodb';

const [email, role] = process.argv.slice(2);
if (!email || !['admin', 'manager', 'customer'].includes(role)) {
  console.error('Usage: npm run set-role -- <email> <admin|manager|customer>');
  process.exit(1);
}
const client = new MongoClient(process.env.MONGODB_URI);
try {
  await client.connect();
  const db = process.env.DB_NAME ? client.db(process.env.DB_NAME) : client.db();
  const r = await db.collection('user').updateOne(
    { email: email.toLowerCase() },
    { $set: { role, status: 'active', updatedAt: new Date() } }
  );
  if (!r.matchedCount) console.error(`No user found with email ${email}. Register on the website first.`);
  else console.log(`✔ ${email} is now "${role}"`);
} finally {
  await client.close();
}
