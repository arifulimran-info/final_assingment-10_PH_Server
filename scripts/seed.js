// Usage: npm run seed -- manager@email.com
// Inserts the default categories and 6 demo packages (with menus) owned by the given manager.
// The user must already be registered; this script promotes them to "manager".
import 'dotenv/config';
import { MongoClient, ObjectId } from 'mongodb';
import { DEFAULT_CATEGORIES } from '../src/utils/constants.js';

const email = (process.argv[2] || '').toLowerCase();
if (!email) { console.error('Usage: npm run seed -- <manager-email>'); process.exit(1); }

const img = (id) => `https://images.unsplash.com/${id}?w=1000&q=80`;
const item = (name, category, description, image = '') => ({ id: new ObjectId().toString(), name, category, description, image });
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const client = new MongoClient(process.env.MONGODB_URI);
try {
  await client.connect();
  const db = process.env.DB_NAME ? client.db(process.env.DB_NAME) : client.db();
  const manager = await db.collection('user').findOne({ email });
  if (!manager) throw new Error(`No registered user with email ${email}. Register on the website first.`);
  const managerId = String(manager._id);
  await db.collection('user').updateOne({ _id: manager._id }, { $set: {
    role: 'manager', status: 'active',
    businessName: manager.businessName || 'Royal Feast Catering',
    businessDescription: manager.businessDescription || 'Dhaka-based caterers serving weddings, corporate events and family gatherings with authentic Bangladeshi and continental menus for over 10 years.',
    businessPhone: manager.businessPhone || '01700000000', businessAddress: manager.businessAddress || 'Gulshan-2, Dhaka',
    updatedAt: new Date(),
  } });

  const now = new Date();
  for (const c of DEFAULT_CATEGORIES) {
    await db.collection('categories').updateOne({ slug: slug(c.name) }, { $setOnInsert: { ...c, slug: slug(c.name), createdAt: now, updatedAt: now } }, { upsert: true });
  }

  const packages = [
    { name: 'Royal Wedding Feast', category: 'Wedding Catering', price: 1250, min: 150, featured: true, image: img('photo-1519225421980-715cb0215aed'),
      short: 'A grand 8-item wedding spread with kacchi biryani, roast and live dessert counter.',
      long: 'Make your wedding unforgettable with our signature feast. Professional chefs, uniformed serving staff, premium crockery and full buffet setup are included. Ideal for large celebrations of 150+ guests.',
      menu: [item('Chicken Roast', 'Appetizer', 'Slow-cooked spiced roast served with polao'), item('Kacchi Biryani', 'Main Course', 'Dhaka-style mutton kacchi with aromatic basmati'), item('Beef Rezala', 'Main Course', 'Rich white-gravy beef curry'), item('Mixed Vegetable', 'Side Dish', 'Seasonal vegetables, lightly spiced'), item('Green Salad', 'Salad', 'Cucumber, tomato, carrot and lemon dressing'), item('Firni & Jilapi', 'Dessert', 'Classic rice pudding and hot jilapi'), item('Borhani', 'Beverage', 'Traditional spiced yoghurt drink')] },
    { name: 'Classic Wedding Buffet', category: 'Wedding Catering', price: 850, min: 100, featured: false, image: img('photo-1555244162-803834f70033'),
      short: 'A well-balanced buffet for mid-size weddings and engagement ceremonies.',
      long: 'A crowd-pleasing buffet with Bengali favourites, a live salad counter and desserts. Includes buffet tables, chafing dishes and 6 serving staff per 100 guests.',
      menu: [item('Vegetable Samosa', 'Appetizer', 'Crispy pastry with spiced vegetable filling'), item('Chicken Polao', 'Main Course', 'Fragrant polao with tender chicken'), item('Beef Bhuna', 'Main Course', 'Dry-roasted beef with caramelised onion'), item('Dal Tadka', 'Side Dish', 'Yellow lentils tempered with garlic'), item('Mishti Doi', 'Dessert', 'Sweet set yoghurt in clay pot'), item('Soft Drinks', 'Beverage', 'Assorted chilled soft drinks')] },
    { name: 'Executive Lunch Box', category: 'Corporate Catering', price: 420, min: 30, featured: true, image: img('photo-1512621776951-a57141f2eefd'),
      short: 'Individually packed hygienic lunch boxes for meetings and office events.',
      long: 'Perfect for conferences, trainings and board meetings. Each guest receives a sealed lunch box with a main, side, salad and dessert, delivered on time with disposable cutlery.',
      menu: [item('Grilled Chicken Rice Bowl', 'Main Course', 'Herb grilled chicken on steamed rice'), item('Sauteed Vegetables', 'Side Dish', 'Light garlic-butter vegetables'), item('Fresh Garden Salad', 'Salad', 'Crisp seasonal greens'), item('Chocolate Brownie', 'Dessert', 'Fudgy brownie square'), item('Mineral Water', 'Beverage', '500ml bottle')] },
    { name: 'Birthday Party Delight', category: 'Birthday Party Catering', price: 520, min: 40, featured: true, image: img('photo-1530103862676-de8c9debad1d'),
      short: 'Fun, colourful party food that kids and adults both love.',
      long: 'Pizza, nuggets, pasta and a sweet table to keep every guest smiling. Includes party-themed serving setup and a dedicated host for the buffet.',
      menu: [item('Chicken Nuggets', 'Appetizer', 'Golden crispy nuggets with dip'), item('Cheese Pizza', 'Main Course', 'Freshly baked mozzarella pizza'), item('Creamy Pasta', 'Main Course', 'Penne in white sauce with chicken'), item('French Fries', 'Side Dish', 'Crinkle-cut fries'), item('Chocolate Cupcakes', 'Dessert', 'Mini cupcakes with frosting'), item('Fruit Punch', 'Beverage', 'Chilled mixed fruit punch')] },
    { name: 'Garden BBQ Experience', category: 'Outdoor Event Catering', price: 980, min: 50, featured: false, image: img('photo-1555939594-58d7cb561ad1'),
      short: 'Live grill counter with skewers, kebabs and smoky sides for open-air events.',
      long: 'Our chefs set up a live barbecue at your venue. Includes grill stations, tables, serving staff and cleanup. Great for rooftop, garden and picnic events.',
      menu: [item('Chicken Tikka Skewers', 'Appetizer', 'Charcoal-grilled marinated chicken'), item('Seekh Kebab', 'Main Course', 'Minced beef kebabs with mint chutney'), item('Grilled Fish', 'Main Course', 'Lemon-herb marinated fillet'), item('Naan & Paratha', 'Side Dish', 'Fresh from the tandoor'), item('Coleslaw', 'Salad', 'Creamy cabbage and carrot salad'), item('Lemon Mint Cooler', 'Beverage', 'Fresh lemon and mint')] },
    { name: 'Family Reunion Platter', category: 'Family Gathering Catering', price: 640, min: 20, featured: false, image: img('photo-1414235077428-338989a2e8c0'),
      short: 'Home-style Bengali favourites for family get-togethers and iftar parties.',
      long: 'Comforting, home-cooked flavours served family style. Ideal for reunions, iftar, aqiqah and small festive gatherings.',
      menu: [item('Beguni & Piyaju', 'Appetizer', 'Crisp fritters'), item('Chicken Khichuri', 'Main Course', 'Slow-cooked rice and lentils with chicken'), item('Hilsa Curry', 'Main Course', 'Mustard hilsa, Bengali style'), item('Aloo Bhaji', 'Side Dish', 'Spiced fried potato'), item('Payesh', 'Dessert', 'Creamy rice pudding'), item('Lassi', 'Beverage', 'Sweet chilled lassi')] },
  ];

  let created = 0;
  for (const p of packages) {
    const exists = await db.collection('packages').findOne({ managerId, name: p.name });
    if (exists) continue;
    await db.collection('packages').insertOne({
      name: p.name, shortDescription: p.short, description: p.long, category: p.category, image: p.image, images: [p.image],
      pricePerPerson: p.price, minGuests: p.min, menuItems: p.menu, menuCount: p.menu.length,
      additionalInfo: 'Includes professional serving staff, crockery and setup. Venue access required 2 hours before service.',
      status: 'active', visibility: 'published', featured: p.featured, isDeleted: false, managerInactive: false,
      managerId, managerName: manager.name, businessName: manager.businessName || 'Royal Feast Catering',
      ratingAvg: 0, ratingCount: 0, createdAt: now, updatedAt: now,
    });
    created += 1;
  }
  console.log(`✔ Seed complete. ${created} package(s) created for ${email}.`);
} catch (e) {
  console.error('✖', e.message);
  process.exitCode = 1;
} finally {
  await client.close();
}
