import {
  pgTable,
  text,
  integer,
  boolean,
  doublePrecision,
  timestamp,
  uuid,
  jsonb,
  uniqueIndex,
  index,
} from 'drizzle-orm/pg-core';

export type DietType = 'veg' | 'jain' | 'eggetarian' | 'nonveg';
export type OrderStatus =
  | 'PLACED'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'CANCELLED';

export const users = pgTable('users', {
  id: uuid('id').defaultRandom().primaryKey(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  name: text('name').notNull().default('Diner'),
  diet: text('diet').$type<DietType>().notNull().default('veg'),
  allergens: text('allergens').array().notNull().default([]),
  defaultBudget: integer('default_budget').notNull().default(50000), // paise (₹500)
  city: text('city').notNull().default('Bengaluru'),
  address: text('address').notNull().default('MG Road, Bengaluru'),
  lat: doublePrecision('lat').notNull().default(12.9716),
  lng: doublePrecision('lng').notNull().default(77.5946),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const apiTokens = pgTable(
  'api_tokens',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tokenHash: text('token_hash').notNull().unique(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_api_tokens_user_id').on(table.userId)]
);

export const restaurants = pgTable(
  'restaurants',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    city: text('city').notNull(),
    cuisine: text('cuisine').notNull(),
    rating: doublePrecision('rating').notNull().default(4.0),
    lat: doublePrecision('lat').notNull(),
    lng: doublePrecision('lng').notNull(),
    openHours: text('open_hours').notNull(), // "HH:MM-HH:MM", shown to users only
    isOpen: boolean('is_open').notNull(), // decides whether orders are accepted
    description: text('description').notNull().default(''),
  },
  (table) => [index('idx_restaurants_city').on(table.city)]
);

export const dishes = pgTable(
  'dishes',
  {
    id: text('id').primaryKey(),
    restaurantId: text('restaurant_id')
      .notNull()
      .references(() => restaurants.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    price: integer('price').notNull(), // integer paise
    veg: boolean('veg').notNull(),
    containsEgg: boolean('contains_egg').notNull().default(false),
    jainFriendly: boolean('jain_friendly').notNull().default(false),
    spiceLevel: integer('spice_level').notNull(), // 0 (none) to 5 (hottest)
    allergens: text('allergens').array(), // nullable: null means unknown allergen data
    prepMinutes: integer('prep_minutes').notNull().default(15),
    available: boolean('available').notNull().default(true),
  },
  (table) => [index('idx_dishes_restaurant_id').on(table.restaurantId)]
);

export const carts = pgTable('carts', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id')
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: 'cascade' }),
  restaurantId: text('restaurant_id').references(() => restaurants.id, { onDelete: 'set null' }),
  version: integer('version').notNull().default(1),
  shareCode: text('share_code').unique(), // set while the host shares this cart with friends
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const cartItems = pgTable(
  'cart_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    cartId: uuid('cart_id')
      .notNull()
      .references(() => carts.id, { onDelete: 'cascade' }),
    dishId: text('dish_id')
      .notNull()
      .references(() => dishes.id, { onDelete: 'cascade' }),
    quantity: integer('quantity').notNull(),
    addedBy: text('added_by'), // friend names from a group order; null for the host
  },
  (table) => [uniqueIndex('uq_cart_items_cart_dish').on(table.cartId, table.dishId)]
);

export const confirmations = pgTable(
  'confirmations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    cartHash: text('cart_hash').notNull(),
    total: integer('total').notNull(), // paise
    maxTotal: integer('max_total').notNull(), // paise
    stage: integer('stage').notNull().default(1), // 1 or 2
    humanApprovedAt: timestamp('human_approved_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_confirmations_user_id').on(table.userId)]
);

export const orders = pgTable(
  'orders',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    restaurantId: text('restaurant_id')
      .notNull()
      .references(() => restaurants.id),
    total: integer('total').notNull(), // paise
    status: text('status').$type<OrderStatus>().notNull().default('PLACED'),
    etaMinutes: integer('eta_minutes').notNull(),
    placedAt: timestamp('placed_at', { withTimezone: true }).defaultNow().notNull(),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    confirmationId: uuid('confirmation_id')
      .notNull()
      .unique()
      .references(() => confirmations.id),
  },
  (table) => [index('idx_orders_user_id').on(table.userId)]
);

export const orderItems = pgTable(
  'order_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    dishId: text('dish_id')
      .notNull()
      .references(() => dishes.id),
    name: text('name').notNull(),
    unitPrice: integer('unit_price').notNull(), // paise
    quantity: integer('quantity').notNull(),
  },
  (table) => [index('idx_order_items_order_id').on(table.orderId)]
);

export const chatMessages = pgTable(
  'chat_messages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').$type<'user' | 'assistant' | 'system'>().notNull(),
    content: text('content').notNull(),
    toolCalls: jsonb('tool_calls'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_chat_messages_user_id').on(table.userId)]
);
