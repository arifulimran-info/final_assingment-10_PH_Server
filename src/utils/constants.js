export const ROLES = { ADMIN: 'admin', MANAGER: 'manager', CUSTOMER: 'customer' };

export const BOOKING_STATUS = ['Pending', 'Confirmed', 'Preparation', 'In Progress', 'Completed', 'Rejected', 'Cancelled'];
// Event workflow: Confirmed -> Preparation -> In Progress -> Completed
export const EVENT_FLOW = ['Confirmed', 'Preparation', 'In Progress', 'Completed'];
export const ACTIVE_EVENT_STATUSES = ['Confirmed', 'Preparation', 'In Progress'];

// payment status values stored on a booking
export const PAYMENT_STATUS = ['Unpaid', 'Awaiting Payment', 'Pending', 'Paid', 'Failed', 'Refunded'];
// a Completed booking in one of these states can still be paid
export const PAYABLE_STATES = ['Awaiting Payment', 'Pending', 'Failed'];
export const TRANSACTION_STATUS = ['Pending', 'Paid', 'Failed', 'Refunded'];

export const MENU_CATEGORIES = ['Appetizer', 'Main Course', 'Side Dish', 'Salad', 'Soup', 'Dessert', 'Beverage', 'Other'];

// what the public is allowed to see
export const PUBLIC_PACKAGE_FILTER = {
  visibility: 'published',
  status: 'active',
  isDeleted: { $ne: true },
  managerInactive: { $ne: true },
};

export const DEFAULT_CATEGORIES = [
  { name: 'Wedding Catering', description: 'Elegant multi-course menus for the biggest day of your life.', image: 'https://images.unsplash.com/photo-1519225421980-715cb0215aed?w=900&q=80', icon: 'heart' },
  { name: 'Corporate Catering', description: 'Reliable lunches, conferences and office events handled with care.', image: 'https://images.unsplash.com/photo-1511795409834-ef04bbd61622?w=900&q=80', icon: 'briefcase' },
  { name: 'Birthday Party Catering', description: 'Fun, colourful menus for kids and adults alike.', image: 'https://images.unsplash.com/photo-1530103862676-de8c9debad1d?w=900&q=80', icon: 'cake' },
  { name: 'Outdoor Event Catering', description: 'Barbecue, picnic and garden party packages.', image: 'https://images.unsplash.com/photo-1555939594-58d7cb561ad1?w=900&q=80', icon: 'tree' },
  { name: 'Family Gathering Catering', description: 'Homestyle feasts for reunions, iftar and festive get-togethers.', image: 'https://images.unsplash.com/photo-1414235077428-338989a2e8c0?w=900&q=80', icon: 'users' },
];
