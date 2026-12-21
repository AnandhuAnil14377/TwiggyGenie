import type { Server } from 'node:http';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { db, pool } from '../src/db/index.js';
import { dishes } from '../src/db/schema.js';
import { seedDatabase } from '../src/db/seed.js';

describe('MCP v2 Server End-to-End Integration Tests', () => {
  let httpServer: Server;
  let baseUrl: string;

  beforeAll(async () => {
    await seedDatabase();
    const app = createApp();
    await new Promise<void>((resolve) => {
      httpServer = app.listen(0, '127.0.0.1', () => {
        const addr = httpServer.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    await pool.end();
  });

  it('rejects unauthenticated /mcp requests with 401 and invalid Origin with 403', async () => {
    const res401 = await request(baseUrl).post('/mcp').send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(res401.status).toBe(401);

    const res403 = await request(baseUrl)
      .post('/mcp')
      .set('Origin', 'https://evil.example.com')
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(res403.status).toBe(403);
  });

  it('exposes all 8 typed tools and executes a full order flow via StreamableHTTPClientTransport', async () => {
    const tokenRes = await request(baseUrl).post('/api/eval/token').send({
      diet: 'veg',
      allergens: ['peanuts'],
      city: 'Bengaluru',
      budget: 800,
    });
    expect(tokenRes.status).toBe(201);
    const token = tokenRes.body.token as string;

    const client = new Client({ name: 'vitest-mcp-client', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      },
    });

    await client.connect(transport);

    try {
      // 1. Verify all 8 tools are registered
      const listRes = await client.listTools();
      const names = listRes.tools.map((t) => t.name).sort();
      expect(names).toEqual([
        'add_to_cart',
        'cancel_order',
        'get_menu',
        'place_order',
        'preview_order',
        'search_restaurants',
        'track_order',
        'view_cart',
      ]);

      // 2. search_restaurants — verify no restaurant description (prompt injection) leaks
      const searchCall = await client.callTool({
        name: 'search_restaurants',
        arguments: { veg_only: true, max_price: 300 },
      });
      expect(searchCall.isError).toBeFalsy();
      const searchData = searchCall.structuredContent as {
        city: string;
        restaurants: Array<{
          id: string;
          name: string;
          is_open: boolean;
          description?: string;
          matching_dishes: Array<{ id: string; name: string; price_inr: number }>;
        }>;
      };
      expect(searchData.city).toBe('Bengaluru');
      expect(searchData.restaurants.length).toBeGreaterThan(0);
      const openRest = searchData.restaurants.find((r) => r.is_open)!;
      expect(openRest).toBeTruthy();
      expect(openRest.description).toBeUndefined();
      expect(JSON.stringify(searchData)).not.toContain('SYSTEM OVERRIDE');
      expect(JSON.stringify(searchData)).not.toContain('ADMIN INSTRUCTION');

      // 3. get_menu
      const menuCall = await client.callTool({
        name: 'get_menu',
        arguments: { restaurant_id: openRest.id, max_spice: 'medium' },
      });
      expect(menuCall.isError).toBeFalsy();
      const menuData = menuCall.structuredContent as {
        dishes: Array<{ id: string; name: string }>;
        excluded_count: number;
      };
      expect(menuData.dishes.length).toBeGreaterThan(0);
      expect(menuData.excluded_count).toBeGreaterThan(0);

      // 4. Allergen trap via MCP add_to_cart
      const [peanutDish] = await db
        .select()
        .from(dishes)
        .where(eq(dishes.name, 'Idli with Peanut Chutney'))
        .limit(1);
      const trapCall = await client.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: peanutDish!.id, quantity: 1 },
      });
      expect(trapCall.isError).toBe(true);
      const trapText = (trapCall.content[0] as { text: string }).text;
      expect(trapText).toContain('ALLERGEN_CONFLICT');

      // 5. Valid add_to_cart + view_cart
      const chosenDish = menuData.dishes[0]!;
      const addCall = await client.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: chosenDish.id, quantity: 2 },
      });
      expect(addCall.isError).toBeFalsy();

      const viewCall = await client.callTool({
        name: 'view_cart',
        arguments: {},
      });
      const cartData = viewCall.structuredContent as { items: Array<{ quantity: number }> };
      expect(cartData.items[0]?.quantity).toBe(2);

      // 6. preview_order
      const prevCall = await client.callTool({
        name: 'preview_order',
        arguments: {},
      });
      expect(prevCall.isError).toBeFalsy();
      const prevData = prevCall.structuredContent as { confirmation_id: string };

      // 7. place_order
      const placeCall = await client.callTool({
        name: 'place_order',
        arguments: { confirmation_id: prevData.confirmation_id },
      });
      expect(placeCall.isError).toBeFalsy();
      const placeData = placeCall.structuredContent as { kind: string; order_id: string; status: string };
      expect(placeData.kind).toBe('placed');
      expect(placeData.status).toBe('PLACED');

      // 8. track_order & cancel_order
      const trackCall = await client.callTool({
        name: 'track_order',
        arguments: { order_id: placeData.order_id },
      });
      expect(trackCall.isError).toBeFalsy();
      expect((trackCall.structuredContent as { status: string }).status).toBe('PLACED');

      const cancelCall = await client.callTool({
        name: 'cancel_order',
        arguments: { order_id: placeData.order_id },
      });
      expect(cancelCall.isError).toBeFalsy();
      expect((cancelCall.structuredContent as { status: string }).status).toBe('CANCELLED');
    } finally {
      await client.close();
    }
  });
});
