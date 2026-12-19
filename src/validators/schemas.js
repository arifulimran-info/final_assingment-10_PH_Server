import { z } from 'zod';
import { MENU_CATEGORIES } from '../utils/constants.js';

export const trimmed = (min, max, label) =>
  z
    .string({ required_error: `${label} is required`, invalid_type_error: `${label} must be text` })
    .trim()
    .min(min, `${label} must be at least ${min} characters`)
    .max(max, `${label} must be at most ${max} characters`);

export const num = (label) =>
  z.coerce.number({ required_error: `${label} is required`, invalid_type_error: `${label} must be a number` });

const url = z.string().trim().url('Enter a valid image URL').max(1500);
const optionalUrl = z.union([url, z.literal('')]).optional();
const phone = z.string().trim().regex(/^\+?[0-9\-\s]{7,15}$/, 'Enter a valid phone number');
const optionalPhone = z.union([phone, z.literal('')]).optional();

export const pagingFields = {
  page: z.coerce.number().int().min(1).optional().default(1),
  limit: z.coerce.number().int().min(1).max(100).optional().default(10),
};

/* ---------- packages ---------- */
export const menuItemSchema = z.object({
  id: z.string().optional(),
  name: trimmed(2, 80, 'Menu item name'),
  image: optionalUrl,
  description: trimmed(3, 300, 'Menu item description'),
  category: z.enum(MENU_CATEGORIES, { errorMap: () => ({ message: `Food category must be one of: ${MENU_CATEGORIES.join(', ')}` }) }),
});

export const packageSchema = z.object({
  name: trimmed(3, 100, 'Package name'),
  shortDescription: trimmed(10, 200, 'Short description'),
  description: trimmed(20, 3000, 'Description'),
  category: trimmed(2, 80, 'Category'),
  image: url,
  images: z.array(url).max(8, 'You can add up to 8 gallery images').optional().default([]),
  pricePerPerson: num('Price per person').positive('Price per person must be greater than 0').max(100000),
  minGuests: num('Minimum guests').int('Minimum guests must be a whole number').min(1).max(10000),
  menuItems: z.array(menuItemSchema).min(1, 'Add at least one menu item').max(60, 'A package can have up to 60 menu items'),
  additionalInfo: z.string().trim().max(2000).optional().default(''),
  status: z.enum(['active', 'inactive']).optional().default('active'),
});

export const packageUpdateSchema = packageSchema.partial();

/* ---------- bookings ---------- */
export const bookingCreateSchema = z.object({
  packageId: z.string({ required_error: 'Package is required' }),
  eventType: trimmed(2, 60, 'Event type'),
  eventDate: z.string({ required_error: 'Event date is required' }).regex(/^\d{4}-\d{2}-\d{2}$/, 'Event date must be in YYYY-MM-DD format'),
  eventTime: z.union([z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Event time must be HH:MM'), z.literal('')]).optional().default(''),
  location: trimmed(5, 300, 'Event location'),
  guests: num('Number of guests').int('Guest count must be a whole number').min(1, 'At least 1 guest is required').max(10000),
  contactPhone: phone,
  specialInstructions: z.string().trim().max(1000, 'Special instructions are too long').optional().default(''),
});

export const bookingListQuery = z.object({
  ...pagingFields,
  status: z.string().trim().optional(),
  paymentStatus: z.string().trim().optional(),
  search: z.string().trim().max(100).optional(),
});

export const reportSchema = z.object({ reason: trimmed(10, 500, 'Reason') });
export const reviewSchema = z.object({
  rating: num('Rating').int().min(1, 'Rating must be 1-5').max(5, 'Rating must be 1-5'),
  comment: trimmed(5, 800, 'Review comment'),
});

export const decisionSchema = z
  .object({ action: z.enum(['accept', 'reject']), reason: z.string().trim().max(500).optional().default('') })
  .refine((d) => d.action === 'accept' || d.reason.length >= 3, { message: 'Please provide a reason for rejecting', path: ['reason'] });

export const eventStatusSchema = z.object({
  status: z.enum(['Preparation', 'In Progress', 'Completed']),
  note: z.string().trim().max(300).optional().default(''),
});

/* ---------- account ---------- */
export const profileSchema = z.object({
  name: trimmed(2, 80, 'Name').optional(),
  image: optionalUrl,
  phone: optionalPhone,
  address: z.string().trim().max(300).optional(),
  businessName: z.string().trim().min(2, 'Business name must be at least 2 characters').max(100).optional(),
  businessDescription: z.string().trim().max(1500).optional(),
  businessPhone: optionalPhone,
  businessAddress: z.string().trim().max(300).optional(),
  businessImage: optionalUrl,
});

export const contactSchema = z.object({
  name: trimmed(2, 80, 'Name'),
  email: z.string().trim().toLowerCase().email('Enter a valid email address'),
  subject: trimmed(3, 150, 'Subject'),
  message: trimmed(10, 2000, 'Message'),
});
export const newsletterSchema = z.object({ email: z.string().trim().toLowerCase().email('Enter a valid email address') });

/* ---------- admin ---------- */
export const categorySchema = z.object({
  name: trimmed(2, 80, 'Category name'),
  description: trimmed(5, 400, 'Description'),
  image: url,
  icon: z.string().trim().max(40).optional().default(''),
});
