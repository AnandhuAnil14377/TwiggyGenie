import type { Server } from 'node:http';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isAffirmativeConfirmation, localTime, runAgentTurn } from '../src/agent/chat.js';
import { createApp } from '../src/app.js';
import { config } from '../src/config.js';
import { db } from '../src/db/index.js';
import { dishes, orders, restaurants } from '../src/db/schema.js';
import { seedDatabase } from '../src/db/seed.js';
import { createEvalUserAndToken } from '../src/services/auth.js';
import { addToCart } from '../src/services/cart.js';
import { isMaxTotalAuthorized } from '../src/services/guardrails.js';
import { previewOrder } from '../src/services/order.js';
import { call, installFakeGemini, lastConfirmationId, type FakeGemini } from './helpers/fakeGemini.js';

let server: Server;
let mcpUrl: string;
let gemini: FakeGemini;
const originalConfig = { ...config };

beforeAll(async () => {
  await seedDatabase();
  Object.assign(config, { LLM_PROVIDER: 'gemini', LLM_MODEL: '', LLM_API_KEY: 'fake-key' });
  gemini = installFakeGemini();
  await new Promise<void>((resolve) => {
    server = createApp().listen(0, '127.0.0.1', () => resolve());
  });
  mcpUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`;
});

afterAll(async () => {
  gemini.restore();
  Object.assign(config, originalConfig);
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function setup(budget: number, quantity: (price: number) => number) {
  const { user, token } = await createEvalUserAndToken({ diet: 'veg', allergens: [], city: 'Mumbai', budget });
  const rows = await db
    .select({ dish: dishes, rest: restaurants })
    .from(dishes)
    .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
    .where(and(eq(restaurants.city, 'Mumbai'), eq(dishes.veg, true), eq(dishes.available, true)));
  const row = rows.find(
    (r) =>
      !r.dish.containsEgg &&
      r.dish.price >= 15000 &&
      r.dish.price < 40000 &&
      r.rest.isOpen
  )!;
  await addToCart(user.id, { dish_id: row.dish.id, quantity: quantity(row.dish.price) });
  const turn = (message: string, extra: Partial<Parameters<typeof runAgentTurn>[0]> = {}) =>
    runAgentTurn({ user, bearerToken: token, message, mcpUrl, ...extra });
  const placed = () => db.select().from(orders).where(eq(orders.userId, user.id));
  return { user, dish: row.dish, turn, placed };
}

describe('Genie confirmation gate against a misbehaving model', () => {
  it('needs a second human yes above ₹2,000 even if the model calls place_order twice', async () => {
    const t = await setup(9000, (price) => Math.ceil(210000 / price));
    const preview = await previewOrder(t.user.id);

    gemini.script([
      call('place_order', { confirmation_id: preview.confirmation_id }),
      (body) => call('place_order', { confirmation_id: lastConfirmationId(body) }),
      { text: 'Please confirm once more.' },
    ]);
    const first = await t.turn('yes');
    expect(first.toolCalls.map((c) => c.ok)).toEqual([true, false]);
    expect(await t.placed()).toHaveLength(0);

    const stage2 = (first.toolCalls[0]!.output as { confirmation_id: string }).confirmation_id;
    gemini.script([call('place_order', { confirmation_id: stage2 }), { text: 'Placed.' }]);
    await t.turn('yes');
    expect(await t.placed()).toHaveLength(1);
  });

  it('does not extend an approval to a cart the model changed in the same turn', async () => {
    const t = await setup(9000, () => 1);
    await previewOrder(t.user.id);
    gemini.script([
      call('add_to_cart', { dish_id: t.dish.id, quantity: 4 }),
      call('preview_order'),
      (body) => call('place_order', { confirmation_id: lastConfirmationId(body) }),
      { text: 'Please confirm the new total.' },
    ]);
    const res = await t.turn('yes');
    expect(res.toolCalls.at(-1)).toMatchObject({ name: 'place_order', ok: false });
    expect(await t.placed()).toHaveLength(0);
  });

  it('does not carry an unused approval into a later message', async () => {
    const t = await setup(9000, () => 1);
    await previewOrder(t.user.id);
    gemini.script([{ text: 'One moment.' }]);
    await t.turn('yes');
    gemini.script([{ text: 'Sure.' }]);
    await t.turn('wait, what is the ETA?');
    const tools = gemini.requests.at(-1)!.tools as Array<{ functionDeclarations: Array<{ name: string }> }>;
    const names = tools.flatMap((x) => x.functionDeclarations.map((f) => f.name));
    expect(names).toContain('preview_order');
    expect(names).not.toContain('place_order');
  });

  it('places a confirmed order even if the model tries to preview the same cart again', async () => {
    const t = await setup(9000, () => 1);
    const { confirmation_id } = await previewOrder(t.user.id);
    gemini.script([call('preview_order'), call('place_order', { confirmation_id }), { text: 'Placed.' }]);
    const res = await t.turn('yes');
    expect(res.toolCalls.map((c) => c.ok)).toEqual([false, true]);
    expect(await t.placed()).toHaveLength(1);
  });

  it('does not let a yes to a later question approve an earlier preview', async () => {
    const t = await setup(9000, () => 1);
    const { confirmation_id } = await previewOrder(t.user.id);
    gemini.script([{ text: 'That is from another restaurant. Replace your cart?' }]);
    await t.turn('add a chocolate brownie');
    gemini.script([call('place_order', { confirmation_id }), { text: 'Okay.' }]);
    await t.turn('yes').catch(() => {}); // the tool is not offered, so the call itself may fail
    expect(await t.placed()).toHaveLength(0);
  });

  it('only treats a message as a yes when nothing else is being asked', () => {
    for (const m of ['Yes, place it.', 'ok go ahead', 'yes please confirm my order', 'haan ji kar do']) {
      expect(isAffirmativeConfirmation(m), m).toBe(true);
    }
    for (const m of ['ok show me desserts', 'yes, what is the ETA?', 'okay make it two', 'confirm?', 'yes 3 of them']) {
      expect(isAffirmativeConfirmation(m), m).toBe(false);
    }
  });
});

describe('Time of day', () => {
  it('uses India time whatever the server clock is set to', () => {
    expect(localTime(new Date('2026-12-27T07:35:00Z'))).toBe('13:05 (lunch time)');
    expect(localTime(new Date('2026-12-27T19:00:00Z'))).toBe('00:30 (late-night snack time)');
    expect(localTime(new Date('2026-12-27T15:00:00Z'))).toBe('20:30 (dinner time)');
  });
});

describe('Genie budget gate', () => {
  it('refuses a raised max_total the user never stated, and allows one they did', async () => {
    const t = await setup(100, () => 1);
    gemini.script([call('preview_order', { max_total: 9999 }), { text: 'Over budget.' }]);
    const refused = await t.turn('preview it');
    expect(refused.toolCalls[0]).toMatchObject({ name: 'preview_order', ok: false });

    gemini.script([call('preview_order', { max_total: 900 }), { text: 'Here you go.' }]);
    const allowed = await t.turn('My budget for this order is ₹900, preview it');
    expect(allowed.toolCalls[0]).toMatchObject({ name: 'preview_order', ok: true });
  });

  it('parses stated amounts', () => {
    expect(isMaxTotalAuthorized(300, 500, [])).toBe(true); // lowering is always fine
    expect(isMaxTotalAuthorized(1200, 500, ['make it ₹1,200'])).toBe(true);
    expect(isMaxTotalAuthorized(2000, 500, ['budget 2k'])).toBe(true);
    expect(isMaxTotalAuthorized(800, 500, ['800 is fine'])).toBe(true);
    expect(isMaxTotalAuthorized(2000, 500, ['the feast above ₹2,000'])).toBe(false);
    expect(isMaxTotalAuthorized(1000, 500, ['budget 600'])).toBe(false);
  });
});

describe('LLM provider errors', () => {
  it('surfaces the real cause instead of "No output generated"', async () => {
    const t = await setup(900, () => 1);
    gemini.failWith(400, 'API key not valid');
    await expect(t.turn('hi')).rejects.toMatchObject({ name: 'LlmError', kind: 'auth', retryable: false });
    gemini.failWith(429, 'Quota exceeded');
    await expect(t.turn('hi')).rejects.toMatchObject({ kind: 'rate_limit', retryable: true });
    gemini.failWith(429, 'Quota exceeded for GenerateRequestsPerDayPerProjectPerModel-FreeTier');
    await expect(t.turn('hi')).rejects.toMatchObject({ kind: 'daily_quota', retryable: false });
    gemini.failWith(404, 'model not found');
    await expect(t.turn('hi')).rejects.toMatchObject({ kind: 'model_not_found', retryable: false });
  }, 60000);

  it('waits out a short rate limit without the user noticing', async () => {
    const t = await setup(900, () => 1);
    gemini.script([{ text: 'Hello!' }]);
    gemini.failWith(429, 'Quota exceeded', 3);
    expect((await t.turn('hi')).replied).toBe(true);
  });

  it('gives up on a provider that never answers', async () => {
    const t = await setup(900, () => 1);
    config.LLM_TIMEOUT_MS = 200;
    gemini.hang();
    await expect(t.turn('hi')).rejects.toMatchObject({ kind: 'unavailable', retryable: true });
  }, 5000);

  it('never reports success when the model returns nothing', async () => {
    const t = await setup(900, () => 1);
    gemini.script([{ text: '' }]);
    const res = await t.turn('hi');
    expect(res.replied).toBe(false);
    expect(res.reply).not.toMatch(/done/i);
  });
});
