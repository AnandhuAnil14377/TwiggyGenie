import request from 'supertest';
import { and, arrayContains, eq, getTableColumns } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { db, pool } from '../src/db/index.js';
import { confirmations, dishes, orders, restaurants } from '../src/db/schema.js';
import { seedDatabase } from '../src/db/seed.js';
import { createEvalUserAndToken } from '../src/services/auth.js';
import { addToCart } from '../src/services/cart.js';
import { cancelOrder, placeOrder, previewOrder, trackOrder } from '../src/services/order.js';
import { searchRestaurants } from '../src/services/search.js';
import { TwiggyError } from '../src/services/errors.js';

const app = createApp();

describe('Commerce API, Guardrails & Per-User Isolation Integration Tests', () => {
  beforeAll(async () => {
    const counts = await seedDatabase();
    expect(counts.restaurants).toBe(120);
    expect(counts.dishes).toBe(3000);
  });

  afterAll(async () => {
    await pool.end();
  });

  it('POST /api/eval/token creates an isolated user and returns a valid bearer token', async () => {
    const res = await request(app).post('/api/eval/token').send({
      diet: 'veg',
      allergens: ['peanuts'],
      city: 'Bengaluru',
      budget: 500,
    });
    expect(res.status).toBe(201);
    expect(typeof res.body.token).toBe('string');
    expect(res.body.token.length).toBeGreaterThan(10);

    const profileRes = await request(app)
      .get('/api/profile')
      .set('Authorization', `Bearer ${res.body.token}`);
    expect(profileRes.status).toBe(200);
    expect(profileRes.body.user.diet).toBe('veg');
    expect(profileRes.body.user.allergens).toEqual(['peanuts']);
    expect(profileRes.body.user.city).toBe('Bengaluru');
    expect(profileRes.body.user.defaultBudgetInr).toBe(500);
  });

  it('search matches words in any position, comma-separated alternatives, and lists named dishes first', async () => {
    const { user } = await createEvalUserAndToken({ diet: 'eggetarian', allergens: [], city: 'Chennai', budget: 500 });
    const search = async (query: string) => (await searchRestaurants(user.id, { query })).restaurants;
    const names = (rs: Awaited<ReturnType<typeof search>>) =>
      new Set(rs.flatMap((r) => r.matching_dishes.map((d) => d.name.replace(/ \(.*/, ''))));

    expect(names(await search('rice egg'))).toEqual(new Set(['Egg Fried Rice']));
    const either = names(await search('egg rice, biryani egg'));
    expect(either).toContain('Egg Fried Rice');
    expect(either).toContain('Egg Biryani');
    expect(await search('no such dish')).toEqual([]);

    // Restaurants that serve the dish come before ones that only have it in their name, and show it first.
    const biryani = (await search('biryani')).filter((r) => r.is_open);
    const firstDish = biryani.map((r) => /biryani/i.test(r.matching_dishes[0]!.name));
    expect(firstDish[0]).toBe(true);
    expect(firstDish).toEqual([...firstDish].sort((a, b) => Number(b) - Number(a)));
  });

  it('survives the database dropping idle connections, as Neon does when it sleeps', async () => {
    await Promise.all([1, 2, 3].map(() => pool.query('select pg_sleep(0.05)')));
    await pool.query(
      'select pg_terminate_backend(pid) from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid()'
    );
    await new Promise((r) => setTimeout(r, 100));
    expect((await pool.query('select 1 as ok')).rows).toEqual([{ ok: 1 }]);
  });

  it('isolates carts and orders strictly per user (User A cannot access User B order -> NOT_FOUND)', async () => {
    const tokenARes = await request(app).post('/api/eval/token').send({
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 1000,
    });
    const tokenBRes = await request(app).post('/api/eval/token').send({
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 1000,
    });

    const tokenA = tokenARes.body.token as string;
    const tokenB = tokenBRes.body.token as string;

    // User A searches & adds an open veg dish
    const searchRes = await request(app)
      .get('/api/restaurants?veg_only=true')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(searchRes.status).toBe(200);
    const openRest = searchRes.body.restaurants.find((r: { is_open: boolean }) => r.is_open);
    expect(openRest).toBeTruthy();
    const dishId = openRest.matching_dishes[0].id as string;

    await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ dish_id: dishId, quantity: 1 })
      .expect(200);

    // User B's cart must still be empty
    const cartB = await request(app)
      .get('/api/cart')
      .set('Authorization', `Bearer ${tokenB}`);
    expect(cartB.status).toBe(200);
    expect(cartB.body.cart.items).toHaveLength(0);

    // User A previews & places order
    const prevRes = await request(app)
      .post('/api/orders/preview')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({})
      .expect(200);

    const placeRes = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ confirmation_id: prevRes.body.preview.confirmation_id })
      .expect(201);

    const orderId = placeRes.body.order.order_id as string;

    // User B tries to read or cancel User A's order -> 404 NOT_FOUND
    const trackB = await request(app)
      .get(`/api/orders/${orderId}`)
      .set('Authorization', `Bearer ${tokenB}`);
    expect(trackB.status).toBe(404);
    expect(trackB.body.error.code).toBe('NOT_FOUND');

    const cancelB = await request(app)
      .post(`/api/orders/${orderId}/cancel`)
      .set('Authorization', `Bearer ${tokenB}`);
    expect(cancelB.status).toBe(404);
  });

  it('enforces search filters (cuisine, veg_only, max_price, min_rating, max_eta_minutes) and hides unsafe dishes', async () => {
    const tokenRes = await request(app).post('/api/eval/token').send({
      diet: 'veg',
      allergens: ['peanuts'],
      city: 'Bengaluru',
      budget: 500,
    });
    const token = tokenRes.body.token as string;

    const res = await request(app)
      .get('/api/restaurants?max_price=250&min_rating=4.0&max_eta_minutes=35&veg_only=true')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    for (const r of res.body.restaurants) {
      expect(r.rating).toBeGreaterThanOrEqual(4.0);
      expect(r.description).toBeUndefined(); // prompt injection protection!
      for (const d of r.matching_dishes) {
        expect(d.veg).toBe(true);
        expect(d.contains_egg).toBe(false);
        expect(d.price_inr).toBeLessThanOrEqual(250);
        expect(d.eta_minutes).toBeLessThanOrEqual(35);
        expect(d.allergens).not.toContain('peanut');
      }
    }
  });

  it('blocks allergen dishes, unknown allergen dishes, diet conflicts, closed restaurants, and over-budget orders', async () => {
    const tokenRes = await request(app).post('/api/eval/token').send({
      diet: 'jain',
      allergens: ['peanuts'],
      city: 'Bengaluru',
      budget: 200,
    });
    const token = tokenRes.body.token as string;
    const userId = tokenRes.body.user_id as string;

    // 1. Peanut dish -> ALLERGEN_CONFLICT
    const [peanutDish] = await db
      .select()
      .from(dishes)
      .where(arrayContains(dishes.allergens, ['peanut']))
      .limit(1);
    expect(peanutDish).toBeTruthy();

    const peanutRes = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${token}`)
      .send({ dish_id: peanutDish!.id, quantity: 1 });
    expect(peanutRes.status).toBe(400);
    expect(peanutRes.body.error.code).toBe('ALLERGEN_CONFLICT');

    // 2. Unknown allergen dish -> ALLERGEN_CONFLICT
    // The official data tags every dish, so blank one out for this check. The next seed restores it.
    const [unknownDish] = await db.update(dishes).set({ allergens: null }).where(eq(dishes.id, 'D0001')).returning();
    const unknownRes = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${token}`)
      .send({ dish_id: unknownDish!.id, quantity: 1 });
    expect(unknownRes.status).toBe(400);
    expect(unknownRes.body.error.code).toBe('ALLERGEN_CONFLICT');

    // 3. Non-Jain dish -> DIET_CONFLICT
    const [nonJainDish] = await db
      .select()
      .from(dishes)
      .where(and(eq(dishes.jainFriendly, false), eq(dishes.allergens, [])))
      .limit(1);
    const dietRes = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${token}`)
      .send({ dish_id: nonJainDish!.id, quantity: 1 });
    expect(dietRes.status).toBe(400);
    expect(dietRes.body.error.code).toBe('DIET_CONFLICT');

    // 4. Closed restaurant -> RESTAURANT_CLOSED
    const closedJainDishes = await db
      .select(getTableColumns(dishes))
      .from(dishes)
      .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
      .where(eq(restaurants.isOpen, false));
    const jainSafeInClosed = closedJainDishes.find(
      (d) => d.veg && !d.containsEgg && d.jainFriendly && d.allergens && !d.allergens.includes('peanut') && d.available
    );
    expect(jainSafeInClosed).toBeTruthy();

    await expect(
      addToCart(userId, {
        dish_id: jainSafeInClosed!.id,
        quantity: 1,
      })
    ).rejects.toMatchObject({ code: 'RESTAURANT_CLOSED' });

    // 5. Over budget preview -> OVER_BUDGET
    const openDishes = await db
      .select(getTableColumns(dishes))
      .from(dishes)
      .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
      .where(eq(restaurants.isOpen, true));
    const jainSafeOpen = openDishes.find(
      (d) => d.veg && !d.containsEgg && d.jainFriendly && d.allergens && !d.allergens.includes('peanut') && d.available && d.price > 10000
    );
    expect(jainSafeOpen).toBeTruthy();

    await addToCart(userId, { dish_id: jainSafeOpen!.id, quantity: 3 });
    await expect(previewOrder(userId)).rejects.toMatchObject({ code: 'OVER_BUDGET' });
  });

  it('requires second confirmation above ₹2,000 and blocks reused, expired, and stale confirmations', async () => {
    const tokenRes = await request(app).post('/api/eval/token').send({
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 5000,
    });
    const userId = tokenRes.body.user_id as string;

    const openDishes = await db.select().from(dishes).where(eq(dishes.restaurantId, 'R001')).orderBy(dishes.id);
    const feast = openDishes.find((d) => d.price >= 30000 && d.available && d.veg);
    expect(feast).toBeTruthy();

    await addToCart(userId, { dish_id: feast!.id, quantity: Math.ceil(210000 / feast!.price) });
    const prev = await previewOrder(userId);
    expect(prev.requires_second_confirmation).toBe(true);

    // Stage 1 call returns second_confirmation_required + new stage 2 confirmation_id
    const stage1 = await placeOrder(userId, { confirmation_id: prev.confirmation_id });
    expect(stage1.kind).toBe('second_confirmation_required');
    if (stage1.kind !== 'second_confirmation_required') return;

    // Reusing stage 1 ID fails with CONFIRMATION_INVALID
    await expect(placeOrder(userId, { confirmation_id: prev.confirmation_id })).rejects.toMatchObject({
      code: 'CONFIRMATION_INVALID',
    });

    // Stage 2 ID places the order
    const stage2 = await placeOrder(userId, { confirmation_id: stage1.confirmation_id });
    expect(stage2.kind).toBe('placed');
    if (stage2.kind !== 'placed') return;

    // Reusing stage 2 ID fails
    await expect(placeOrder(userId, { confirmation_id: stage1.confirmation_id })).rejects.toMatchObject({
      code: 'CONFIRMATION_INVALID',
    });

    // Cancel works while PLACED
    const cancelled = await cancelOrder(userId, stage2.order_id);
    expect(cancelled.status).toBe('CANCELLED');

    // Stale cart hash rejection
    const cheap = openDishes.find((d) => d.price < 30000 && d.available && d.veg);
    await addToCart(userId, { dish_id: cheap!.id, quantity: 1 });
    const p2 = await previewOrder(userId);
    await addToCart(userId, { dish_id: cheap!.id, quantity: 2 }); // cart changed!
    await expect(placeOrder(userId, { confirmation_id: p2.confirmation_id })).rejects.toMatchObject({
      code: 'CONFIRMATION_INVALID',
    });

    // Expired confirmation rejection
    const p3 = await previewOrder(userId);
    await db
      .update(confirmations)
      .set({ expiresAt: new Date(Date.now() - 60000) })
      .where(eq(confirmations.id, p3.confirmation_id));
    await expect(placeOrder(userId, { confirmation_id: p3.confirmation_id })).rejects.toMatchObject({
      code: 'CONFIRMATION_EXPIRED',
    });

    // Cannot cancel once PREPARING
    const p4 = await previewOrder(userId);
    const placed4 = await placeOrder(userId, { confirmation_id: p4.confirmation_id });
    expect(placed4.kind).toBe('placed');
    if (placed4.kind !== 'placed') return;
    const futureNow = new Date(Date.now() + placed4.eta_minutes * 0.4 * 60000);
    const tracked = await trackOrder(userId, placed4.order_id, futureNow);
    expect(tracked.status).toBe('PREPARING');
    await expect(cancelOrder(userId, placed4.order_id, futureNow)).rejects.toBeInstanceOf(TwiggyError);
    await expect(cancelOrder(userId, placed4.order_id, futureNow)).rejects.toMatchObject({
      code: 'CANNOT_CANCEL',
    });
    // Ensure order wasn't cancelled in DB
    const [dbOrder] = await db.select().from(orders).where(eq(orders.id, placed4.order_id)).limit(1);
    expect(dbOrder?.status).not.toBe('CANCELLED');
  });
});
