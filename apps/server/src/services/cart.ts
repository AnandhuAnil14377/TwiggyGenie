import { and, eq, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import { cartItems, carts, dishes, restaurants, users } from '../db/schema.js';
import { TwiggyError } from './errors.js';
import { calculateEtaMinutes } from './eta.js';
import {
  allergenTags,
  assertDishSafeForUser,
  checkAllergenSafety,
  checkDietSafety,
  sanitizeCatalogText,
} from './guardrails.js';

export interface CartItemView {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price_inr: number;
  unit_price_paise: number;
  line_total_inr: number;
  line_total_paise: number;
  veg: boolean;
  contains_egg: boolean;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  prep_minutes: number;
}

export interface CartView {
  cart_id: string | null;
  version: number;
  restaurant: {
    id: string;
    name: string;
    city: string;
    is_open: boolean;
  } | null;
  items: CartItemView[];
  subtotal_inr: number;
  subtotal_paise: number;
  delivery_fee_inr: number;
  delivery_fee_paise: number;
  total_inr: number;
  total_paise: number;
  budget_inr: number;
  budget_paise: number;
  eta_minutes: number | null;
  warnings: string[];
}

export async function viewCart(userId: string): Promise<CartView> {
  const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user) throw new TwiggyError('NOT_FOUND', 'User not found.', 404);

  const [cart] = await db.select().from(carts).where(eq(carts.userId, userId)).limit(1);

  if (!cart) {
    return {
      cart_id: null,
      version: 0,
      restaurant: null,
      items: [],
      subtotal_inr: 0,
      subtotal_paise: 0,
      delivery_fee_inr: 0,
      delivery_fee_paise: 0,
      total_inr: 0,
      total_paise: 0,
      budget_inr: Math.round(user.defaultBudget / 100),
      budget_paise: user.defaultBudget,
      eta_minutes: null,
      warnings: [],
    };
  }

  const rows = await db
    .select({
      quantity: cartItems.quantity,
      dish: dishes,
    })
    .from(cartItems)
    .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
    .where(eq(cartItems.cartId, cart.id));

  if (rows.length === 0 || !cart.restaurantId) {
    return {
      cart_id: cart.id,
      version: cart.version,
      restaurant: null,
      items: [],
      subtotal_inr: 0,
      subtotal_paise: 0,
      delivery_fee_inr: 0,
      delivery_fee_paise: 0,
      total_inr: 0,
      total_paise: 0,
      budget_inr: Math.round(user.defaultBudget / 100),
      budget_paise: user.defaultBudget,
      eta_minutes: null,
      warnings: [],
    };
  }

  const [rest] = await db
    .select()
    .from(restaurants)
    .where(eq(restaurants.id, cart.restaurantId))
    .limit(1);

  const warnings: string[] = [];
  let subtotalPaise = 0;
  let maxPrep = 0;

  const items: CartItemView[] = rows.map(({ quantity, dish }) => {
    const linePaise = dish.price * quantity;
    subtotalPaise += linePaise;
    if (dish.prepMinutes > maxPrep) maxPrep = dish.prepMinutes;

    if (!checkAllergenSafety(dish.allergens, user.allergens, dish.name).safe) {
      warnings.push(`${sanitizeCatalogText(dish.name, 60)} conflicts with your allergen settings.`);
    }
    if (!checkDietSafety(dish, user.diet).safe) {
      warnings.push(`${sanitizeCatalogText(dish.name, 60)} conflicts with your ${user.diet} diet.`);
    }
    if (!dish.available) {
      warnings.push(`${sanitizeCatalogText(dish.name, 60)} is currently unavailable.`);
    }

    return {
      dish_id: dish.id,
      name: sanitizeCatalogText(dish.name, 80),
      quantity,
      unit_price_inr: Math.round(dish.price / 100),
      unit_price_paise: dish.price,
      line_total_inr: Math.round(linePaise / 100),
      line_total_paise: linePaise,
      veg: dish.veg,
      contains_egg: dish.containsEgg,
      jain_friendly: dish.jainFriendly,
      spice_level: dish.spiceLevel,
      allergens: dish.allergens ?? [],
      prep_minutes: dish.prepMinutes,
    };
  });

  for (const a of user.allergens.flatMap((x) => x.split(/[,;/&]/)).filter((x) => x.trim() && allergenTags(x).length === 0)) {
    warnings.push(`Our menus don't track ${sanitizeCatalogText(a, 40)}. Check with the restaurant before ordering.`);
  }

  const isOpen = rest?.isOpen ?? false;
  if (rest && !isOpen) {
    warnings.push(`${sanitizeCatalogText(rest.name, 60)} is currently closed.`);
  }
  if (subtotalPaise > user.defaultBudget) {
    warnings.push(
      `Cart total ₹${Math.round(subtotalPaise / 100)} exceeds your ₹${Math.round(user.defaultBudget / 100)} budget.`
    );
  }
  if (subtotalPaise > 200000) {
    warnings.push('Orders above ₹2,000 require a second confirmation.');
  }

  const etaMinutes = rest
    ? calculateEtaMinutes(user.lat, user.lng, rest.lat, rest.lng, maxPrep)
    : null;

  return {
    cart_id: cart.id,
    version: cart.version,
    restaurant: rest
      ? {
          id: rest.id,
          name: sanitizeCatalogText(rest.name, 80),
          city: rest.city,
          is_open: isOpen,
        }
      : null,
    items,
    subtotal_inr: Math.round(subtotalPaise / 100),
    subtotal_paise: subtotalPaise,
    delivery_fee_inr: 0,
    delivery_fee_paise: 0,
    total_inr: Math.round(subtotalPaise / 100),
    total_paise: subtotalPaise,
    budget_inr: Math.round(user.defaultBudget / 100),
    budget_paise: user.defaultBudget,
    eta_minutes: etaMinutes,
    warnings,
  };
}

export async function addToCart(
  userId: string,
  input: {
    dish_id: string;
    quantity: number;
    replace_cart?: boolean;
  }
): Promise<CartView> {
  if (!Number.isInteger(input.quantity) || input.quantity < 0 || input.quantity > 25) {
    throw new TwiggyError('VALIDATION_ERROR', 'Quantity must be an integer between 0 and 25.', 400);
  }

  await db.transaction(async (tx) => {
    const [user] = await tx.select().from(users).where(eq(users.id, userId)).limit(1);
    if (!user) throw new TwiggyError('NOT_FOUND', 'User not found.', 404);

    // Ensure cart row exists
    let [cart] = await tx.select().from(carts).where(eq(carts.userId, userId)).limit(1).for('update');
    if (!cart) {
      const [inserted] = await tx
        .insert(carts)
        .values({ userId, restaurantId: null, version: 1 })
        .returning();
      cart = inserted!;
    }

    if (input.quantity === 0) {
      await tx
        .delete(cartItems)
        .where(and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, input.dish_id)));

      const remaining = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(cartItems)
        .where(eq(cartItems.cartId, cart.id));
      const count = remaining[0]?.count ?? 0;

      await tx
        .update(carts)
        .set({
          restaurantId: count === 0 ? null : cart.restaurantId,
          shareCode: count === 0 ? null : cart.shareCode,
          version: cart.version + 1,
          updatedAt: new Date(),
        })
        .where(eq(carts.id, cart.id));
      return;
    }

    const [dish] = await tx.select().from(dishes).where(eq(dishes.id, input.dish_id)).limit(1);
    if (!dish) {
      throw new TwiggyError('NOT_FOUND', 'Dish not found.', 404);
    }

    const [rest] = await tx
      .select()
      .from(restaurants)
      .where(eq(restaurants.id, dish.restaurantId))
      .limit(1);
    if (!rest) {
      throw new TwiggyError('NOT_FOUND', 'Restaurant not found.', 404);
    }

    // Guardrail 1: Allergen & Diet & Availability (in code)
    assertDishSafeForUser(dish, user);

    // Guardrail 2: Closed restaurant
    if (!rest.isOpen) {
      throw new TwiggyError(
        'RESTAURANT_CLOSED',
        `${sanitizeCatalogText(rest.name, 60)} is closed and not taking orders right now.`,
        400
      );
    }

    // Guardrail 3: Single restaurant per cart
    const existingItems = await tx
      .select()
      .from(cartItems)
      .where(eq(cartItems.cartId, cart.id));

    if (existingItems.length > 0 && cart.restaurantId && cart.restaurantId !== rest.id) {
      if (!input.replace_cart) {
        throw new TwiggyError(
          'DIFFERENT_RESTAURANT',
          'Your cart already contains items from another restaurant. Confirm replacing the cart to switch restaurants.',
          409,
          { currentRestaurantId: cart.restaurantId, newRestaurantId: rest.id }
        );
      }
      await tx.delete(cartItems).where(eq(cartItems.cartId, cart.id));
    }

    await tx
      .insert(cartItems)
      .values({
        cartId: cart.id,
        dishId: dish.id,
        quantity: input.quantity,
      })
      .onConflictDoUpdate({
        target: [cartItems.cartId, cartItems.dishId],
        set: { quantity: input.quantity },
      });

    await tx
      .update(carts)
      .set({
        restaurantId: rest.id,
        // A group link is for one restaurant's cart, so it ends when the cart is replaced.
        shareCode: cart.restaurantId === rest.id ? cart.shareCode : null,
        version: cart.version + 1,
        updatedAt: new Date(),
      })
      .where(eq(carts.id, cart.id));
  });

  return viewCart(userId);
}

export async function clearCart(userId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const [cart] = await tx.select().from(carts).where(eq(carts.userId, userId)).limit(1).for('update');
    if (!cart) return;
    await tx.delete(cartItems).where(eq(cartItems.cartId, cart.id));
    await tx
      .update(carts)
      .set({ restaurantId: null, shareCode: null, version: cart.version + 1, updatedAt: new Date() })
      .where(eq(carts.id, cart.id));
  });
}
