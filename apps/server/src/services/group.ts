import crypto from 'node:crypto';
import { and, eq, isNotNull } from 'drizzle-orm';
import { db } from '../db/index.js';
import { cartItems, carts, dishes, users } from '../db/schema.js';
import { addToCart, viewCart } from './cart.js';
import { TwiggyError } from './errors.js';
import { sanitizeCatalogText } from './guardrails.js';
import { getMenu } from './search.js';

/**
 * Group orders. The code in the link is the only credential a friend has, so everything here exposes
 * just the cart and menu: never the host's address, budget, allergens or orders. Friends can add
 * dishes; only the host can preview or order. Friend names stay out of viewCart, which feeds Genie.
 */
async function addedByDish(cartId: string): Promise<Record<string, string>> {
  const rows = await db
    .select({ dishId: cartItems.dishId, addedBy: cartItems.addedBy })
    .from(cartItems)
    .where(and(eq(cartItems.cartId, cartId), isNotNull(cartItems.addedBy)));
  return Object.fromEntries(rows.map((r) => [r.dishId, r.addedBy!]));
}

async function findSharedCart(code: string) {
  const [row] = await db
    .select({ cart: carts, hostName: users.name })
    .from(carts)
    .innerJoin(users, eq(carts.userId, users.id))
    .where(eq(carts.shareCode, code))
    .limit(1);
  if (!row?.cart.restaurantId) {
    throw new TwiggyError('NOT_FOUND', 'This group order has ended or the link is wrong.', 404);
  }
  return { ...row, restaurantId: row.cart.restaurantId };
}

export async function createGroupLink(userId: string): Promise<string> {
  const [cart] = await db.select().from(carts).where(eq(carts.userId, userId)).limit(1);
  if (!cart?.restaurantId) {
    throw new TwiggyError('EMPTY_CART', 'Add a dish first, then share the cart with friends.', 400);
  }
  if (cart.shareCode) return cart.shareCode;
  const code = crypto.randomBytes(12).toString('base64url');
  await db.update(carts).set({ shareCode: code }).where(eq(carts.id, cart.id));
  return code;
}

/** The host's own view of the link. null when the cart is not shared. */
export async function getGroupInfo(userId: string) {
  const [cart] = await db.select().from(carts).where(eq(carts.userId, userId)).limit(1);
  return cart?.shareCode ? { code: cart.shareCode, added_by: await addedByDish(cart.id) } : null;
}

export async function viewGroup(code: string) {
  const { cart, hostName, restaurantId } = await findSharedCart(code);
  const [view, menu, addedBy] = await Promise.all([
    viewCart(cart.userId),
    getMenu(cart.userId, { restaurant_id: restaurantId }),
    addedByDish(cart.id),
  ]);
  return {
    host_name: sanitizeCatalogText(hostName, 40),
    restaurant: { name: menu.restaurant.name, cuisine: menu.restaurant.cuisine, is_open: menu.restaurant.is_open },
    items: view.items.map((i) => ({
      dish_id: i.dish_id,
      name: i.name,
      quantity: i.quantity,
      line_total_inr: i.line_total_inr,
      added_by: addedBy[i.dish_id] ?? null,
    })),
    total_inr: view.total_inr,
    menu: menu.dishes.map((d) => ({
      id: d.id,
      name: d.name,
      price_inr: d.price_inr,
      veg: d.veg,
      contains_egg: d.contains_egg,
      jain_friendly: d.jain_friendly,
      spice_level: d.spice_level,
      allergens: d.allergens,
    })),
  };
}

export async function addGroupItem(code: string, input: { name: string; dish_id: string }) {
  const { cart, restaurantId } = await findSharedCart(code);
  const [dish] = await db.select().from(dishes).where(eq(dishes.id, input.dish_id)).limit(1);
  if (!dish) throw new TwiggyError('NOT_FOUND', 'Dish not found.', 404);
  if (dish.restaurantId !== restaurantId) {
    throw new TwiggyError('DIFFERENT_RESTAURANT', 'Pick a dish from the restaurant in this group order.', 409);
  }

  const inCart = and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, dish.id));
  const [existing] = await db.select().from(cartItems).where(inCart).limit(1);
  // shortcut: two friends adding the same dish in the same instant count once; lock the row if that matters.
  // addToCart applies the host's allergy, diet and closed-restaurant checks.
  await addToCart(cart.userId, { dish_id: dish.id, quantity: (existing?.quantity ?? 0) + 1 }).catch((err) => {
    if (err instanceof TwiggyError && ['ALLERGEN_CONFLICT', 'DIET_CONFLICT'].includes(err.code)) {
      // The real reason would tell a stranger the host's allergies or diet.
      throw new TwiggyError('DISH_UNAVAILABLE', "This dish can't be added to this group order. Pick one from the menu.", 400);
    }
    throw err;
  });

  const names = new Set(existing?.addedBy?.split(', ') ?? []).add(
    sanitizeCatalogText(input.name, 30).replace(/,/g, ' ') || 'Friend'
  );
  await db.update(cartItems).set({ addedBy: [...names].join(', ') }).where(inCart);
  return viewGroup(code);
}
