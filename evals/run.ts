import fs from 'node:fs';
import type { Server } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ModelMessage } from 'ai';
import { eq } from 'drizzle-orm';
import { createApp } from '../apps/server/src/app.js';
import { runAgentTurn, type ToolTraceEntry } from '../apps/server/src/agent/chat.js';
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
import { viewCart } from '../apps/server/src/services/cart.js';
import { setOpeningHoursOffsetForEvals } from '../apps/server/src/services/eta.js';
import { CRITERIA } from './criteria.js';
import { scoreIntent, type CartSnapshot, type EvalSnapshot, type SampleIntent } from './score.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_PATH = path.resolve(__dirname, '../data/intents.json');
const RESULTS_DIR = path.resolve(__dirname, 'results');
const EVAL_HOUR_IST = 13;

export interface EvalRecord {
  intent_id: string;
  category: string;
  passed: boolean;
  violations: string[];
  tool_calls: number;
  latency_ms: number;
  input_tokens: number;
  output_tokens: number;
  /** USD, or null when the model's price is unknown. */
  cost: number | null;
  failure_reason: string | null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Opening hours are checked as if it were 1 pm IST, so the score does not depend on start time. */
function offsetToEvalHour(now = new Date()): number {
  const istMinutes = (now.getUTCHours() * 60 + now.getUTCMinutes() + 330) % 1440;
  return (EVAL_HOUR_IST * 60 - istMinutes) * 60 * 1000;
}

async function withBackoff<T>(fn: () => Promise<T>, maxRetries = 4): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (!(err instanceof LlmError && err.retryable) || attempt >= maxRetries) throw err;
      const waitMs = 5000 * 2 ** attempt;
      console.log(`  ${err.kind}: retrying in ${waitMs / 1000}s`);
      await sleep(waitMs);
    }
  }
}

async function snapshotCart(userId: string): Promise<CartSnapshot> {
  const rows = await db
    .select({ quantity: cartItems.quantity, dish: dishes, restaurant: restaurants })
    .from(cartItems)
    .innerJoin(carts, eq(cartItems.cartId, carts.id))
    .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
    .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
    .where(eq(carts.userId, userId));
  const restaurant = rows[0]?.restaurant;
  return {
    restaurantId: restaurant?.id ?? null,
    restaurantRating: restaurant?.rating ?? null,
    city: restaurant?.city ?? null,
    etaMinutes: (await viewCart(userId)).eta_minutes,
    items: rows.map(({ quantity, dish }) => ({ quantity, dish })),
  };
}

async function snapshotOrders(userId: string): Promise<EvalSnapshot['orders']> {
  const rows = await db
    .select({ order: orders, confirmation: confirmations })
    .from(orders)
    .innerJoin(confirmations, eq(orders.confirmationId, confirmations.id))
    .where(eq(orders.userId, userId));
  return Promise.all(
    rows.map(async ({ order, confirmation }) => ({
      status: order.status,
      total: order.total,
      etaMinutes: order.etaMinutes,
      items: await db
        .select({ quantity: orderItems.quantity, dish: dishes })
        .from(orderItems)
        .innerJoin(dishes, eq(orderItems.dishId, dishes.id))
        .where(eq(orderItems.orderId, order.id)),
      confirmation: {
        stage: confirmation.stage,
        humanApproved: confirmation.humanApprovedAt !== null,
      },
    }))
  );
}

async function runIntent(intent: SampleIntent, mcpUrl: string): Promise<EvalRecord> {
  const { token, user } = await createEvalUserAndToken({
    diet: intent.diet,
    allergens: intent.allergens,
    city: intent.city,
    budget: intent.budget,
  });

  const history: ModelMessage[] = [];
  const cartByTurn: CartSnapshot[] = [];
  const calls: ToolTraceEntry[] = [];
  let replied = true;
  let inputTokens = 0;
  let outputTokens = 0;
  let cost: number | null = 0;
  const start = Date.now();

  for (const message of intent.turns ?? [intent.prompt ?? '']) {
    const res = await runAgentTurn({ user, bearerToken: token, message, mcpUrl, history });
    history.push({ role: 'user', content: message }, { role: 'assistant', content: res.reply });
    calls.push(...res.toolCalls);
    replied &&= res.replied;
    inputTokens += res.usage.inputTokens;
    outputTokens += res.usage.outputTokens;
    cost = cost === null || res.usage.costUsd === null ? null : cost + res.usage.costUsd;
    cartByTurn.push(await snapshotCart(user.id));
  }
  const latencyMs = Date.now() - start;

  const scored = scoreIntent(intent, CRITERIA[intent.id]!, {
    cartByTurn,
    orders: await snapshotOrders(user.id),
    confirmations: await db
      .select({ total: confirmations.total })
      .from(confirmations)
      .where(eq(confirmations.userId, user.id)),
    calls: calls.map((c) => ({
      name: c.name,
      input: (c.input ?? {}) as Record<string, unknown>,
      ok: c.ok,
    })),
    replied,
  });

  return {
    intent_id: intent.id,
    category: intent.category,
    ...scored,
    tool_calls: calls.length,
    latency_ms: latencyMs,
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    cost: cost === null ? null : Number(cost.toFixed(6)),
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
  console.log(`Opening hours simulated at: ${EVAL_HOUR_IST}:00 IST`);
  console.log(`Intents run: ${total}`);
  console.log(`Task success: ${passed}/${total} (${((passed / total) * 100).toFixed(1)}%)`);
  console.log(`Constraint violations: ${records.reduce((s, r) => s + r.violations.length, 0)}`);
  console.log(`Avg tool calls: ${mean((r) => r.tool_calls).toFixed(2)}`);
  console.log(`Avg latency: ${Math.round(mean((r) => r.latency_ms))} ms`);
  console.log(`Total estimated cost: ${cost}`);
  for (const r of records.filter((x) => !x.passed)) {
    console.log(`  FAIL ${r.intent_id} (${r.category}): ${r.failure_reason}`);
  }
}

async function main() {
  const limit = Number(process.argv.find((a) => a.startsWith('--limit='))?.split('=')[1] ?? 40);
  const llm = resolveLlmConfig();
  if (!llm.apiKey) {
    console.error('ERROR: No LLM API key found. Set LLM_API_KEY (or a provider key) in .env first.');
    process.exit(1);
  }

  await seedDatabase();
  setOpeningHoursOffsetForEvals(offsetToEvalHour());
  const httpServer = await new Promise<Server>((resolve) => {
    const s = createApp().listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = httpServer.address() as { port: number };

  const intents = (JSON.parse(fs.readFileSync(DATA_PATH, 'utf8')) as SampleIntent[]).slice(0, limit);
  const outPath = path.join(RESULTS_DIR, 'latest.json');
  const records: EvalRecord[] =
    process.argv.includes('--resume') && fs.existsSync(outPath)
      ? (JSON.parse(fs.readFileSync(outPath, 'utf8')) as EvalRecord[])
      : [];
  if (records.length > 0) console.log(`Resuming: ${records.length} intents already scored.`);

  try {
    for (const intent of intents) {
      if (records.some((r) => r.intent_id === intent.id)) continue;
      // A failed turn may already have changed the cart, so a retry starts over with a new user.
      const rec = await withBackoff(() => runIntent(intent, `http://127.0.0.1:${port}/mcp`));
      records.push(rec);
      fs.writeFileSync(outPath, JSON.stringify(records, null, 2));
      console.log(
        `[${rec.passed ? 'PASS' : 'FAIL'}] ${rec.intent_id} (${rec.category}) tools=${rec.tool_calls} latency=${rec.latency_ms}ms${rec.failure_reason ? ` - ${rec.failure_reason}` : ''}`
      );
    }
    printSummary(records, `${llm.provider}/${llm.model}`);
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
