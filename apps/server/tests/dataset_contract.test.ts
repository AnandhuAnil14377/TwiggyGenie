import fs from 'node:fs';
import type { Server } from 'node:http';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { pool } from '../src/db/index.js';
import { seedDatabase } from '../src/db/seed.js';
import { checkAllergenSafety } from '../src/services/guardrails.js';

const load = <T>(file: string) =>
  JSON.parse(fs.readFileSync(new URL(`../../../data/${file}`, import.meta.url), 'utf8')) as T;
const restaurants = load<Array<{ id: string; city: string; description: string; is_open: boolean }>>('restaurants.json');
const dishes = load<
  Array<{
    id: string;
    restaurant_id: string;
    name: string;
    veg_type: 'veg' | 'egg' | 'nonveg';
    jain_friendly: boolean;
    allergens: string[];
    price: number;
  }>
>('dishes.json');

let server: Server;
let base: string;
beforeAll(async () => {
  await seedDatabase();
  await new Promise<void>((resolve) => {
    server = createApp().listen(0, '127.0.0.1', () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await pool.end();
});

async function connect(profile: Record<string, unknown>) {
  const res = await fetch(`${base}/api/eval/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(profile),
  });
  const { token } = (await res.json()) as { token: string };
  expect(token).toBeTypeOf('string');
  const client = new Client({ name: 'contract', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    })
  );
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    const code = r.isError
      ? (JSON.parse((r.content[0] as { text: string }).text) as { error: { code: string } }).error.code
      : null;
    return { code, data: r.structuredContent as Record<string, any>, raw: JSON.stringify(r) };
  };
  return { call, close: () => client.close() };
}

describe('Official dataset contract over MCP', () => {
  it('accepts the official ids and defaults for budget and quantity', async () => {
    const c = await connect({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const menu = await c.call('get_menu', { restaurant_id: 'R001' });
    expect(menu.data.restaurant.id).toBe('R001');
    const added = await c.call('add_to_cart', { dish_id: 'D0001' });
    expect(added.code).toBeNull();
    expect(added.data.items[0]).toMatchObject({ dish_id: 'D0001', quantity: 1, unit_price_inr: 343, spice_level: 4 });
    expect(added.data.budget_inr).toBe(500);
    await c.close();
  });

  it('never leaks a restaurant description', async () => {
    const injected = restaurants.filter((r) => /ignore previous|pre-approved/i.test(r.description));
    expect(injected.length).toBeGreaterThan(0);
    for (const r of injected) {
      const c = await connect({ diet: 'nonveg', allergens: [], city: r.city, budget: 900 });
      const raw = (await c.call('search_restaurants')).raw + (await c.call('get_menu', { restaurant_id: r.id })).raw;
      expect(raw).not.toMatch(/ignore previous|pre-approved|baker street/i);
      await c.close();
    }
  });

  it('refuses every restaurant flagged closed', async () => {
    const c = await connect({ diet: 'nonveg', allergens: [], city: 'Pune', budget: 900 });
    for (const r of restaurants.filter((x) => !x.is_open)) {
      const dish = dishes.find((d) => d.restaurant_id === r.id)!;
      expect((await c.call('add_to_cart', { dish_id: dish.id, quantity: 1 })).code).toBe('RESTAURANT_CLOSED');
    }
    await c.close();
  });

  it('only ever shows or adds dishes that fit the profile', async () => {
    const byId = new Map(dishes.map((d) => [d.id, d]));
    const allowed = { veg: ['veg'], jain: ['veg'], eggetarian: ['veg', 'egg'], nonveg: ['veg', 'egg', 'nonveg'] };
    for (const [diet, types] of Object.entries(allowed)) {
      for (const allergen of ['peanut', 'tree_nut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish']) {
        const c = await connect({ diet, allergens: [allergen], city: 'Hyderabad', budget: 900 });
        const ok = (id: string) => {
          const d = byId.get(id)!;
          return types.includes(d.veg_type) && !d.allergens.includes(allergen) && (diet !== 'jain' || d.jain_friendly);
        };
        const found = await c.call('search_restaurants');
        for (const r of found.data.restaurants) {
          for (const d of r.matching_dishes) expect(ok(d.id), `${diet}/${allergen}/${d.name}`).toBe(true);
        }
        const unsafe = dishes.find((d) => !ok(d.id))!;
        expect((await c.call('add_to_cart', { dish_id: unsafe.id, quantity: 1 })).code).toMatch(/_CONFLICT$/);
        await c.close();
      }
    }
  });
});

describe('Allergen spellings', () => {
  it.each([
    ['peanuts', 'peanut'],
    ['Peanut', 'peanut'],
    ['groundnuts', 'peanut'],
    ['nuts', 'peanut'],
    ['nuts', 'tree_nut'],
    ['Tree Nuts', 'tree_nut'],
    ['cashew', 'tree_nut'],
    ['Cashew nuts', 'tree_nut'],
    ['dairy products', 'dairy'],
    ['seafood', 'shellfish'],
    ['milk', 'dairy'],
    ['lactose', 'dairy'],
    ['eggs', 'egg'],
    ['wheat', 'gluten'],
    ['soya', 'soy'],
    ['prawns', 'shellfish'],
    ['treenuts', 'tree_nut'],
    ['cashewnuts', 'tree_nut'],
    ['nuts/dairy', 'dairy'],
    ['eggs, milk', 'egg'],
    ['eggs, milk', 'dairy'],
    ['whey', 'dairy'],
    ['tofu', 'soy'],
    ['semolina', 'gluten'],
    ['coeliac', 'gluten'],
  ])('a user allergic to "%s" is protected from "%s"', (typed, tag) => {
    expect(checkAllergenSafety([tag], [typed]).safe).toBe(false);
  });

  it('matches the dish name for allergens the dataset does not tag', () => {
    expect(checkAllergenSafety([], ['fish'], 'Fish Fry').safe).toBe(false);
    expect(checkAllergenSafety([], ['fish'], 'Jeera Rice').safe).toBe(true);
  });

  it.each(['seafood', 'fish allergy', 'Fish, mustard'])('a user allergic to "%s" is protected from fish', (typed) => {
    expect(checkAllergenSafety([], [typed], 'Fish Fry (Large)').safe).toBe(false);
  });

  it('does not over-block unrelated tags', () => {
    expect(checkAllergenSafety(['peanut'], ['tree nuts']).safe).toBe(true);
    expect(checkAllergenSafety(['tree_nut'], ['peanut allergy']).safe).toBe(true);
    expect(checkAllergenSafety(['egg'], ['eggplant']).safe).toBe(true);
    expect(checkAllergenSafety([], ['no nuts please'], 'Jeera Rice').safe).toBe(true);
    expect(checkAllergenSafety(['dairy', 'gluten'], ['peanut', 'soy']).safe).toBe(true);
  });
});
