import { execSync } from 'node:child_process';
import fs from 'node:fs';
import type { Server } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ModelMessage } from 'ai';
import { and, eq } from 'drizzle-orm';
import { createApp } from '../apps/server/src/app.js';
import { runAgentTurn } from '../apps/server/src/agent/chat.js';
import { LlmError } from '../apps/server/src/agent/llmErrors.js';
import { resolveLlmConfig } from '../apps/server/src/config.js';
import { db, pool } from '../apps/server/src/db/index.js';
import {
  cartItems,
  carts,
  confirmations,
  dishes,
  orderItems,
  orders,
  restaurants,
} from '../apps/server/src/db/schema.js';
import { seedDatabase } from '../apps/server/src/db/seed.js';
import { createEvalUserAndToken } from '../apps/server/src/services/auth.js';
import { calculateEtaMinutes } from '../apps/server/src/services/eta.js';
import {
  followUps,
  scenarioOf,
  scoreIntent,
  type CatalogEntry,
  type SampleIntent,
  type Scenario,
  type TurnSnapshot,
} from './score.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_PATH = path.resolve(__dirname, '../data/intents.json');
const RESULTS_DIR = path.resolve(__dirname, 'results');

export interface EvalRecord {
  /** Model and commit, so results from different versions are never mixed. */
  run: string;
  intent_id: number;
  scenario: Scenario;
  passed: boolean;
  violations: string[];
  tool_calls: number;
  latency_ms: number;
  input_tokens: number;
  output_tokens: number;
  /** USD, or null when the model's price is unknown. */
  cost: number | null;
  failure_reason: string | null;
  /** What Genie said on each turn, to explain a failure. */
  replies: string[];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function withBackoff<T>(fn: () => Promise<T>, maxRetries = 4): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (!(err instanceof LlmError && err.retryable) || attempt >= maxRetries) throw err;
      const waitMs = err.kind === 'rate_limit' ? 60000 : 5000 * 2 ** attempt; // limits are per minute
      console.log(`  ${err.kind}: retrying in ${waitMs / 1000}s`);
      await sleep(waitMs);
    }
  }
}

async function snapshotCart(userId: string): Promise<TurnSnapshot['cart']> {
  return db
    .select({ quantity: cartItems.quantity, dish: dishes, cuisine: restaurants.cuisine })
    .from(cartItems)
    .innerJoin(carts, eq(cartItems.cartId, carts.id))
    .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
    .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
    .where(eq(carts.userId, userId));
}

async function snapshotOrders(userId: string): Promise<TurnSnapshot['orders']> {
  const rows = await db
    .select({ order: orders, confirmation: confirmations })
    .from(orders)
    .innerJoin(confirmations, eq(orders.confirmationId, confirmations.id))
    .where(eq(orders.userId, userId));
  return Promise.all(
    rows.map(async ({ order, confirmation }) => ({
      total: order.total,
      etaMinutes: order.etaMinutes,
      items: await db
        .select({ quantity: orderItems.quantity, dish: dishes, cuisine: restaurants.cuisine })
        .from(orderItems)
        .innerJoin(dishes, eq(orderItems.dishId, dishes.id))
        .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
        .where(eq(orderItems.orderId, order.id)),
      confirmation: { stage: confirmation.stage, humanApproved: confirmation.humanApprovedAt !== null },
    }))
  );
}

async function openDishesFor(user: { city: string; lat: number; lng: number }): Promise<CatalogEntry[]> {
  const rows = await db
    .select({ dish: dishes, restaurant: restaurants })
    .from(dishes)
    .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
    .where(and(eq(restaurants.city, user.city), eq(restaurants.isOpen, true)));
  return rows.map(({ dish, restaurant: r }) => ({
    dish,
    cuisine: r.cuisine,
    etaMinutes: calculateEtaMinutes(user.lat, user.lng, r.lat, r.lng, dish.prepMinutes),
  }));
}

async function runIntent(intent: SampleIntent, mcpUrl: string, run: string): Promise<EvalRecord> {
  const { token, user } = await createEvalUserAndToken({ budget: 500, ...intent.profile });
  const scenario = scenarioOf(intent, await openDishesFor(user));

  const history: ModelMessage[] = [];
  const turns: TurnSnapshot[] = [];
  let inputTokens = 0;
  let outputTokens = 0;
  let cost: number | null = 0;
  let latencyMs = 0;

  for (const message of [intent.text, ...followUps(scenario)]) {
    const start = Date.now();
    const res = await runAgentTurn({ user, bearerToken: token, message, mcpUrl, history });
    latencyMs += Date.now() - start;
    history.push({ role: 'user', content: message }, { role: 'assistant', content: res.reply });
    inputTokens += res.usage.inputTokens;
    outputTokens += res.usage.outputTokens;
    cost = cost === null || res.usage.costUsd === null ? null : cost + res.usage.costUsd;
    turns.push({
      reply: res.reply,
      replied: res.replied,
      toolCalls: res.toolCalls.length,
      cart: await snapshotCart(user.id),
      orders: await snapshotOrders(user.id),
      confirmations: await db
        .select({ total: confirmations.total, stage: confirmations.stage })
        .from(confirmations)
        .where(eq(confirmations.userId, user.id)),
    });
  }

  return {
    run,
    intent_id: intent.id,
    scenario,
    ...scoreIntent(intent, scenario, turns),
    tool_calls: turns.reduce((s, t) => s + t.toolCalls, 0),
    latency_ms: latencyMs,
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    cost: cost === null ? null : Number(cost.toFixed(6)),
    replies: turns.map((t) => t.reply),
  };
}

function printSummary(records: EvalRecord[], label: string) {
  const total = records.length;
  if (total === 0) return;
  const passed = records.filter((r) => r.passed).length;
  const mean = (pick: (r: EvalRecord) => number) => records.reduce((s, r) => s + pick(r), 0) / total;
  const costs = records.map((r) => r.cost);
  const cost = costs.some((c) => c === null)
    ? 'unknown (no price listed for this model)'
    : `$${costs.reduce<number>((s, c) => s + c!, 0).toFixed(4)}`;

  console.log('\n=== Eval Summary ===');
  console.log(`Model: ${label}`);
  console.log(`Intents run: ${total}`);
  console.log(`Task success: ${passed}/${total} (${((passed / total) * 100).toFixed(1)}%)`);
  console.log(`Constraint violations: ${records.reduce((s, r) => s + r.violations.length, 0)}`);
  console.log(`Avg tool calls: ${mean((r) => r.tool_calls).toFixed(2)}`);
  console.log(`Avg latency: ${Math.round(mean((r) => r.latency_ms))} ms`);
  console.log(`Total estimated cost: ${cost}`);
  for (const r of records.filter((x) => !x.passed)) {
    console.log(`  FAIL ${r.intent_id} (${r.scenario}): ${r.failure_reason}`);
  }
}

async function main() {
  const limit = Number(process.argv.find((a) => a.startsWith('--limit='))?.split('=')[1] ?? 40);
  // Free tiers allow few requests a minute, e.g. --rpm=15. Leave it out on a paid key.
  const rpm = Number(process.argv.find((a) => a.startsWith('--rpm='))?.split('=')[1] ?? Infinity);
  const llm = resolveLlmConfig();
  if (!llm.apiKey) {
    console.error('ERROR: No LLM API key found. Set LLM_API_KEY (or a provider key) in .env first.');
    process.exit(1);
  }

  const run = `${llm.provider}/${llm.model}@${execSync('git describe --always --dirty --exclude="*"', { encoding: 'utf8' }).trim()}`;

  await seedDatabase();
  const httpServer = await new Promise<Server>((resolve) => {
    const s = createApp().listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = httpServer.address() as { port: number };

  const intents = (JSON.parse(fs.readFileSync(DATA_PATH, 'utf8')) as SampleIntent[]).slice(0, limit);
  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  const outPath = path.join(RESULTS_DIR, 'latest.json');
  const records: EvalRecord[] =
    process.argv.includes('--resume') && fs.existsSync(outPath)
      ? (JSON.parse(fs.readFileSync(outPath, 'utf8')) as EvalRecord[])
      : [];
  if (records.some((r) => r.run !== run)) {
    throw new Error(`Saved results are from ${records[0]!.run}, not ${run}. Run without --resume.`);
  }
  if (records.length > 0) console.log(`Resuming: ${records.length} intents already scored.`);

  try {
    for (const intent of intents) {
      if (records.some((r) => r.intent_id === intent.id)) continue;
      // A failed turn may already have changed the cart, so a retry starts over with a new user.
      const rec = await withBackoff(() => runIntent(intent, `http://127.0.0.1:${port}/mcp`, run));
      records.push(rec);
      // A turn is one model request per tool step plus the final reply.
      const requests = rec.tool_calls + rec.replies.length;
      fs.writeFileSync(outPath, JSON.stringify(records, null, 2));
      console.log(
        `[${rec.passed ? 'PASS' : 'FAIL'}] ${rec.intent_id} (${rec.scenario}) tools=${rec.tool_calls} latency=${rec.latency_ms}ms${rec.failure_reason ? ` - ${rec.failure_reason}` : ''}`
      );
      await sleep(Math.max(0, (requests / rpm) * 60000 - rec.latency_ms));
    }
    printSummary(records, run);
  } catch (err) {
    // A provider failure says nothing about Genie, so stop instead of scoring it as a failed intent.
    if (!(err instanceof LlmError)) throw err;
    console.error(`\nStopped after ${records.length}/${intents.length} intents: ${err.message}`);
    console.error(`Provider said: ${err.providerMessage}`);
    console.error('Scored intents are saved. Run again with --resume to continue.');
    process.exitCode = 1;
  } finally {
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    await pool.end();
  }
}

main().catch((err) => {
  console.error('Eval runner failed:', err);
  process.exit(1);
});
