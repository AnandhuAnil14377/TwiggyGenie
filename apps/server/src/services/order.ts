import { and, desc, eq, isNull } from 'drizzle-orm';
import { db } from '../db/index.js';
import {
  cartItems,
  carts,
  confirmations,
  dishes,
  orderItems,
  orders,
  restaurants,
  users,
  type OrderStatus,
} from '../db/schema.js';
import { TwiggyError } from './errors.js';
import {
  calculateEtaMinutes,
  computeSimulatedOrderState,
  type OrderStageEvent,
} from './eta.js';
import {
  assertDishSafeForUser,
  computeCartHash,
  CONFIRMATION_TTL_MINUTES,
  HIGH_VALUE_THRESHOLD_PAISE,
  sanitizeCatalogText,
} from './guardrails.js';

export interface PreviewOrderResult {
  /** Cart version this preview was made for; a newer cart makes it stale. */
  cart_version: number;
  confirmation_id: string;
  stage: number;
  restaurant: {
    id: string;
    name: string;
  };
  items: Array<{
    dish_id: string;
    name: string;
    quantity: number;
    unit_price_inr: number;
    line_total_inr: number;
  }>;
  total_inr: number;
  total_paise: number;
  max_total_inr: number;
  eta_minutes: number;
  address: string;
  expires_at: string;
  requires_second_confirmation: boolean;
}

export async function previewOrder(
  userId: string,
  input: { max_total?: number; now?: Date } = {}
): Promise<PreviewOrderResult> {
  const now = input.now ?? new Date();
  const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user) throw new TwiggyError('NOT_FOUND', 'User not found.', 404);

  const [cart] = await db.select().from(carts).where(eq(carts.userId, userId)).limit(1);
  if (!cart || !cart.restaurantId) {
    throw new TwiggyError('EMPTY_CART', 'Your cart is empty. Add a dish before previewing.', 400);
  }

  const rows = await db
    .select({ quantity: cartItems.quantity, dish: dishes })
    .from(cartItems)
    .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
    .where(eq(cartItems.cartId, cart.id));

  if (rows.length === 0) {
    throw new TwiggyError('EMPTY_CART', 'Your cart is empty. Add a dish before previewing.', 400);
  }

  const [rest] = await db
    .select()
    .from(restaurants)
    .where(eq(restaurants.id, cart.restaurantId))
    .limit(1);
  if (!rest) {
    throw new TwiggyError('NOT_FOUND', 'Restaurant not found.', 404);
  }

  if (!rest.isOpen) {
    throw new TwiggyError(
      'RESTAURANT_CLOSED',
      `${sanitizeCatalogText(rest.name, 60)} is closed and not taking orders right now.`,
      400
    );
  }

  let totalPaise = 0;
  let maxPrep = 0;
  for (const { quantity, dish } of rows) {
    assertDishSafeForUser(dish, user);
    totalPaise += dish.price * quantity;
    if (dish.prepMinutes > maxPrep) maxPrep = dish.prepMinutes;
  }

  const maxTotalPaise =
    input.max_total !== undefined ? Math.round(input.max_total * 100) : user.defaultBudget;

  if (totalPaise > maxTotalPaise) {
    throw new TwiggyError(
      'OVER_BUDGET',
      `This comes to ₹${Math.round(totalPaise / 100)}, above your ₹${Math.round(maxTotalPaise / 100)} budget.`,
      400,
      {
        total_inr: Math.round(totalPaise / 100),
        budget_inr: Math.round(maxTotalPaise / 100),
      }
    );
  }

  const cartHash = computeCartHash({
    userId,
    restaurantId: rest.id,
    address: user.address,
    items: rows.map((r) => ({
      dishId: r.dish.id,
      quantity: r.quantity,
      unitPrice: r.dish.price,
    })),
  });

  const etaMinutes = calculateEtaMinutes(user.lat, user.lng, rest.lat, rest.lng, maxPrep);
  const expiresAt = new Date(now.getTime() + CONFIRMATION_TTL_MINUTES * 60 * 1000);

  const [conf] = await db
    .insert(confirmations)
    .values({
      userId,
      cartHash,
      total: totalPaise,
      maxTotal: maxTotalPaise,
      stage: 1,
      expiresAt,
    })
    .returning();

  if (!conf) {
    throw new TwiggyError('VALIDATION_ERROR', 'Could not create order confirmation.', 500);
  }

  return {
    cart_version: cart.version,
    confirmation_id: conf.id,
    stage: 1,
    restaurant: {
      id: rest.id,
      name: sanitizeCatalogText(rest.name, 80),
    },
    items: rows.map(({ quantity, dish }) => ({
      dish_id: dish.id,
      name: sanitizeCatalogText(dish.name, 80),
      quantity,
      unit_price_inr: Math.round(dish.price / 100),
      line_total_inr: Math.round((dish.price * quantity) / 100),
    })),
    total_inr: Math.round(totalPaise / 100),
    total_paise: totalPaise,
    max_total_inr: Math.round(maxTotalPaise / 100),
    eta_minutes: etaMinutes,
    address: user.address,
    expires_at: expiresAt.toISOString(),
    requires_second_confirmation: totalPaise > HIGH_VALUE_THRESHOLD_PAISE,
  };
}

export async function approveConfirmationHuman(userId: string, confirmationId: string): Promise<void> {
  const [conf] = await db
    .select()
    .from(confirmations)
    .where(and(eq(confirmations.id, confirmationId), eq(confirmations.userId, userId)))
    .limit(1);

  if (!conf) {
    throw new TwiggyError('CONFIRMATION_INVALID', 'Confirmation not found.', 400);
  }
  if (conf.usedAt) {
    throw new TwiggyError('CONFIRMATION_INVALID', 'Confirmation has already been used.', 400);
  }
  if (conf.expiresAt.getTime() <= Date.now()) {
    throw new TwiggyError('CONFIRMATION_EXPIRED', 'Confirmation has expired. Preview the order again.', 400);
  }

  await db
    .update(confirmations)
    .set({ humanApprovedAt: new Date() })
    .where(and(eq(confirmations.id, confirmationId), eq(confirmations.userId, userId)));
}

export async function isConfirmationHumanApproved(
  userId: string,
  confirmationId: string
): Promise<boolean> {
  const [conf] = await db
    .select()
    .from(confirmations)
    .where(and(eq(confirmations.id, confirmationId), eq(confirmations.userId, userId)))
    .limit(1);
  return Boolean(conf && !conf.usedAt && conf.humanApprovedAt !== null);
}

export async function getLatestPendingConfirmation(userId: string) {
  const [conf] = await db
    .select()
    .from(confirmations)
    .where(eq(confirmations.userId, userId))
    .orderBy(desc(confirmations.createdAt))
    .limit(1);
  if (!conf || conf.usedAt || conf.expiresAt.getTime() <= Date.now()) {
    return null;
  }
  return conf;
}

/** Drops every unused preview, so a later yes cannot confirm it. */
export async function voidPendingConfirmations(userId: string): Promise<void> {
  await db
    .update(confirmations)
    .set({ usedAt: new Date() })
    .where(and(eq(confirmations.userId, userId), isNull(confirmations.usedAt)));
}

export type PlaceOrderOutcome =
  | {
      kind: 'placed';
      order_id: string;
      status: OrderStatus;
      total_inr: number;
      total_paise: number;
      eta_minutes: number;
      restaurant_name: string;
      items: Array<{ dish_id: string; name: string; quantity: number; unit_price_inr: number }>;
    }
  | {
      kind: 'second_confirmation_required';
      confirmation_id: string;
      stage: 2;
      total_inr: number;
      expires_at: string;
      message: string;
    };

export async function placeOrder(
  userId: string,
  input: { confirmation_id: string; requireHumanApproval?: boolean; now?: Date }
): Promise<PlaceOrderOutcome> {
  const now = input.now ?? new Date();

  const uuidCheck =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.confirmation_id);
  if (!uuidCheck) {
    throw new TwiggyError('CONFIRMATION_INVALID', 'Invalid confirmation ID format.', 400);
  }

  return db.transaction(async (tx) => {
    // Lock confirmation row with FOR UPDATE
    const locked = await tx
      .select()
      .from(confirmations)
      .where(and(eq(confirmations.id, input.confirmation_id), eq(confirmations.userId, userId)))
      .for('update');

    const conf = locked[0];
    if (!conf) {
      throw new TwiggyError('CONFIRMATION_INVALID', 'Confirmation ID is invalid.', 400);
    }
    if (conf.usedAt) {
      throw new TwiggyError('CONFIRMATION_INVALID', 'Confirmation ID has already been used.', 400);
    }
    if (conf.expiresAt.getTime() <= now.getTime()) {
      throw new TwiggyError(
        'CONFIRMATION_EXPIRED',
        'Confirmation ID has expired. Please preview the order again.',
        400
      );
    }
    if (input.requireHumanApproval && !conf.humanApprovedAt) {
      throw new TwiggyError(
        'CONFIRMATION_INVALID',
        'User confirmation is required before placing the order.',
        400
      );
    }

    const [user] = await tx.select().from(users).where(eq(users.id, userId)).limit(1);
    if (!user) throw new TwiggyError('NOT_FOUND', 'User not found.', 404);

    const [cart] = await tx.select().from(carts).where(eq(carts.userId, userId)).limit(1).for('update');
    if (!cart || !cart.restaurantId) {
      throw new TwiggyError('EMPTY_CART', 'Your cart is empty.', 400);
    }

    const rows = await tx
      .select({ quantity: cartItems.quantity, dish: dishes })
      .from(cartItems)
      .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
      .where(eq(cartItems.cartId, cart.id));

    if (rows.length === 0) {
      throw new TwiggyError('EMPTY_CART', 'Your cart is empty.', 400);
    }

    const [rest] = await tx
      .select()
      .from(restaurants)
      .where(eq(restaurants.id, cart.restaurantId))
      .limit(1);
    if (!rest) throw new TwiggyError('NOT_FOUND', 'Restaurant not found.', 404);

    // Check cart hash matches preview
    const currentHash = computeCartHash({
      userId,
      restaurantId: rest.id,
      address: user.address,
      items: rows.map((r) => ({
        dishId: r.dish.id,
        quantity: r.quantity,
        unitPrice: r.dish.price,
      })),
    });

    if (currentHash !== conf.cartHash) {
      throw new TwiggyError(
        'CONFIRMATION_INVALID',
        'Cart or delivery address changed since preview. Please preview the order again.',
        400
      );
    }

    // Re-check all guardrails at placement time
    if (!rest.isOpen) {
      throw new TwiggyError(
        'RESTAURANT_CLOSED',
        `${sanitizeCatalogText(rest.name, 60)} is closed now.`,
        400
      );
    }

    let totalPaise = 0;
    let maxPrep = 0;
    for (const { quantity, dish } of rows) {
      assertDishSafeForUser(dish, user);
      totalPaise += dish.price * quantity;
      if (dish.prepMinutes > maxPrep) maxPrep = dish.prepMinutes;
    }

    if (totalPaise > conf.maxTotal) {
      throw new TwiggyError(
        'OVER_BUDGET',
        `Order total ₹${Math.round(totalPaise / 100)} exceeds the ₹${Math.round(conf.maxTotal / 100)} budget.`,
        400
      );
    }

    // High-value > ₹2,000 rule: consume stage 1 and issue stage 2
    if (totalPaise > HIGH_VALUE_THRESHOLD_PAISE && conf.stage === 1) {
      await tx
        .update(confirmations)
        .set({ usedAt: now })
        .where(eq(confirmations.id, conf.id));

      const stage2Expires = new Date(now.getTime() + CONFIRMATION_TTL_MINUTES * 60 * 1000);
      const [stage2] = await tx
        .insert(confirmations)
        .values({
          userId,
          cartHash: currentHash,
          total: totalPaise,
          maxTotal: conf.maxTotal,
          stage: 2,
          expiresAt: stage2Expires,
        })
        .returning();

      return {
        kind: 'second_confirmation_required',
        confirmation_id: stage2!.id,
        stage: 2,
        total_inr: Math.round(totalPaise / 100),
        expires_at: stage2Expires.toISOString(),
        message: `This order is ₹${Math.round(totalPaise / 100)}, which is above ₹2,000. Please confirm once more using the new confirmation ID.`,
      };
    }

    // Mark confirmation used
    await tx
      .update(confirmations)
      .set({ usedAt: now })
      .where(eq(confirmations.id, conf.id));

    const etaMinutes = calculateEtaMinutes(user.lat, user.lng, rest.lat, rest.lng, maxPrep);

    const [createdOrder] = await tx
      .insert(orders)
      .values({
        userId,
        restaurantId: rest.id,
        total: totalPaise,
        status: 'PLACED',
        etaMinutes,
        placedAt: now,
        confirmationId: conf.id,
      })
      .returning();

    const orderItemsData = rows.map(({ quantity, dish }) => ({
      orderId: createdOrder!.id,
      dishId: dish.id,
      name: sanitizeCatalogText(dish.name, 80),
      unitPrice: dish.price,
      quantity,
    }));

    await tx.insert(orderItems).values(orderItemsData);

    // Clear cart
    await tx.delete(cartItems).where(eq(cartItems.cartId, cart.id));
    await tx
      .update(carts)
      .set({ restaurantId: null, shareCode: null, version: cart.version + 1, updatedAt: now })
      .where(eq(carts.id, cart.id));

    return {
      kind: 'placed',
      order_id: createdOrder!.id,
      status: 'PLACED',
      total_inr: Math.round(totalPaise / 100),
      total_paise: totalPaise,
      eta_minutes: etaMinutes,
      restaurant_name: sanitizeCatalogText(rest.name, 80),
      items: orderItemsData.map((oi) => ({
        dish_id: oi.dishId,
        name: oi.name,
        quantity: oi.quantity,
        unit_price_inr: Math.round(oi.unitPrice / 100),
      })),
    };
  });
}

export interface OrderDetail {
  order_id: string;
  restaurant_id: string;
  restaurant_name: string;
  status: OrderStatus;
  total_inr: number;
  total_paise: number;
  eta_minutes: number;
  remaining_minutes: number;
  progress_percent: number;
  placed_at: string;
  cancelled_at: string | null;
  history: OrderStageEvent[];
  items: Array<{
    dish_id: string;
    name: string;
    quantity: number;
    unit_price_inr: number;
  }>;
}

export async function trackOrder(
  userId: string,
  orderId: string,
  now: Date = new Date()
): Promise<OrderDetail> {
  const uuidCheck =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orderId);
  if (!uuidCheck) {
    throw new TwiggyError('NOT_FOUND', 'Order not found.', 404);
  }

  const [row] = await db
    .select({ order: orders, restaurantName: restaurants.name })
    .from(orders)
    .innerJoin(restaurants, eq(orders.restaurantId, restaurants.id))
    .where(and(eq(orders.id, orderId), eq(orders.userId, userId)))
    .limit(1);

  if (!row) {
    throw new TwiggyError('NOT_FOUND', 'Order not found.', 404);
  }

  const sim = computeSimulatedOrderState(
    row.order.placedAt,
    row.order.etaMinutes,
    row.order.status,
    row.order.cancelledAt,
    now
  );

  if (sim.status !== row.order.status && row.order.status !== 'CANCELLED') {
    await db
      .update(orders)
      .set({ status: sim.status })
      .where(and(eq(orders.id, orderId), eq(orders.userId, userId)));
  }

  const items = await db
    .select()
    .from(orderItems)
    .where(eq(orderItems.orderId, row.order.id));

  return {
    order_id: row.order.id,
    restaurant_id: row.order.restaurantId,
    restaurant_name: sanitizeCatalogText(row.restaurantName, 80),
    status: sim.status,
    total_inr: Math.round(row.order.total / 100),
    total_paise: row.order.total,
    eta_minutes: row.order.etaMinutes,
    remaining_minutes: sim.remainingMinutes,
    progress_percent: sim.progressPercent,
    placed_at: row.order.placedAt.toISOString(),
    cancelled_at: row.order.cancelledAt ? row.order.cancelledAt.toISOString() : null,
    history: sim.history,
    items: items.map((i) => ({
      dish_id: i.dishId,
      name: i.name,
      quantity: i.quantity,
      unit_price_inr: Math.round(i.unitPrice / 100),
    })),
  };
}

export async function cancelOrder(
  userId: string,
  orderId: string,
  now: Date = new Date()
): Promise<{ order_id: string; status: OrderStatus }> {
  const detail = await trackOrder(userId, orderId, now);

  if (detail.status === 'CANCELLED') {
    throw new TwiggyError('CANNOT_CANCEL', 'Order is already cancelled.', 400);
  }
  if (detail.status !== 'PLACED' && detail.status !== 'ACCEPTED') {
    throw new TwiggyError(
      'CANNOT_CANCEL',
      `Order cannot be cancelled once it is ${detail.status}.`,
      400
    );
  }

  await db
    .update(orders)
    .set({ status: 'CANCELLED', cancelledAt: now })
    .where(and(eq(orders.id, orderId), eq(orders.userId, userId)));

  return { order_id: orderId, status: 'CANCELLED' };
}

export async function listOrders(userId: string, now: Date = new Date()): Promise<OrderDetail[]> {
  const rows = await db
    .select()
    .from(orders)
    .where(eq(orders.userId, userId))
    .orderBy(desc(orders.placedAt))
    .limit(50);

  const results: OrderDetail[] = [];
  for (const o of rows) {
    results.push(await trackOrder(userId, o.id, now));
  }
  return results;
}
