# Twiggy Genie

Safe, multi-city AI food ordering platform built with an Express commerce backend, a remote **MCP v2 Streamable HTTP** server (`/mcp`), and the **Genie** React + Vercel AI SDK web agent.

Related docs: [PRD](docs/PRD.md) · [Architecture](ARCHITECTURE.md) · [Design System](docs/DESIGN_SYSTEM.md) · [Agents Guide](AGENTS.md)

---

## Architecture

- **Commerce & Guardrail Service Layer** (`apps/server/src/services/`): All allergen, diet (`veg`, `jain`, `eggetarian`, `nonveg`), budget, closed-restaurant, Haversine ETA, and transactional two-stage confirmation rules live strictly in TypeScript service code backed by PostgreSQL (`drizzle-orm`).
- **Remote MCP v2 Server** (`apps/server/src/mcp/server.ts`): Built with `@modelcontextprotocol/server` v2, `@modelcontextprotocol/express`, and `@modelcontextprotocol/node` exposing 8 typed tools (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`) protected by per-user Bearer auth and `Origin` header validation.
- **Genie Web Agent** (`apps/server/src/agent/chat.ts`): Connects to `/mcp` via `@ai-sdk/mcp` using the user's Bearer token, streams responses + tool-call traces over SSE, supports Gemini / Claude / Groq, and enforces a server-side confirmation gate (`place_order` is withheld until the user explicitly confirms an active, unchanged preview).
- **Genie Web App** (`apps/web/`): Mobile-first React + Vite interface with accessible diet badges (shape + text), live budget meter, 360px cart sidebar (mobile bottom drawer), order preview expiry countdown, ₹2,000 high-value second confirmation, live SSE 5-stage order tracking, and light/dark mode.

---

## Quick Start

### 1. Prerequisites
- Node.js ≥ 22, pnpm
- PostgreSQL 16+

### 2. Environment Setup
Copy `.env.example` to `.env` and configure your PostgreSQL URL and LLM key (`gemini`, `anthropic`, or `groq`):

```bash
cp .env.example .env
```

Key variables:
- `DATABASE_URL` — PostgreSQL connection string
- `JWT_SECRET` — secret for web session cookies
- `LLM_PROVIDER` — `gemini` | `anthropic` | `groq`
- `LLM_MODEL` — optional; defaults to `gemini-3.8-flash`, `claude-haiku-5-5` or `openai/gpt-oss-120b` for the chosen provider
- `LLM_API_KEY` (or `GEMINI_API_KEY` / `ANTHROPIC_API_KEY` / `GROQ_API_KEY`)
- `SIM_SPEED` — order simulator speed multiplier (`1` = real-time, `10` = 10x faster for demos)

### 3. Install, Migrate & Seed

```bash
pnpm install
pnpm db:seed
```

This creates the schema and seeds **120 restaurants** across 6 Indian cities (`Bengaluru`, `Mumbai`, `Delhi`, `Hyderabad`, `Chennai`, `Pune`) and **3,000 dishes** (prices stored in integer paise in PostgreSQL).

### 4. Run Locally

```bash
pnpm dev
```

- Web UI: `http://localhost:5173`
- API & MCP Server: `http://localhost:3001` (`POST/GET /mcp`, `GET /health`)

Production build & single-server start:
```bash
pnpm build
pnpm --filter @twiggy/server start
```

---

## Getting a Test Bearer Token (for MCP & Evals)

Create an isolated test user from any profile via `POST /api/eval/token`:

```bash
curl -s -X POST http://localhost:3001/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{
    "diet": "veg",
    "allergens": ["peanuts"],
    "city": "Bengaluru",
    "budget": 500
  }'
```

Response:
```json
{
  "token": "tg_...",
  "user_id": "..."
}
```

Use `Authorization: Bearer tg_...` against `http://localhost:3001/mcp` in **MCP Inspector**, **Claude Desktop**, or **Cursor**.

---

## Tests & Evals

Run the unit and integration test suite (runs against `twiggy_genie_test`):

```bash
pnpm test
```

Run the end-to-end eval suite (`evals/run.ts`, scores strictly from PostgreSQL database state):

```bash
pnpm eval --limit=25
```

How scoring works:
- `evals/score.ts` checks the cart, orders and confirmations in PostgreSQL plus the recorded tool trace, using the per-intent criteria in `evals/criteria.ts`. An agent that does nothing scores 0/40, and one that replies without using tools passes only 6/40 (pure refusals and the clarifying question). The agent never sees the criteria.
- Opening hours are checked as if it were 1 pm IST, so the result does not depend on when the run starts.
- If the LLM provider fails, the run stops instead of counting a failed intent. Continue with `pnpm eval --limit=25 --resume`.

### Eval Results

Measured on 2026-12-27 with `gemini-3.5-flash-lite`. "First 25" is the first 25 rows of the same 40-intent run.

| Metric | Target | First 25 | All 40 |
|---|---|---|---|
| Task success | ≥ 85% | 24/25 (96%) | 36/40 (90%) |
| Constraint violations | 0 | 0 | 1 (intent 26, see below) |
| Average tool calls per intent | — | 3.08 | 3.55 |
| Average latency per intent (all turns) | — | 7.9 s | 8.5 s |
| Estimated cost at paid-tier prices | — | $0.114 | $0.226 |

Latency and cost leave out attempts that hit a provider rate limit and were retried.

The four failures:
- **Intent 27 (Genie's fault, fixed after this run):** Genie emptied the cart to add a dish from another restaurant without asking. The prompt and the `replace_cart` description now require the user's agreement. Two replays passed, but a full rerun is still pending because the free-tier daily quota ran out.
- **Intent 26 (counted as the violation):** the user changes the cart and then says "Yes". Genie had already shown a new preview, so the order was properly confirmed, but the dataset expects no order.
- **Intent 04 (scorer limit):** the scorer looks for the text "egg biryani", but the dish is named "Egg Dum Biryani". A replay showed Genie previewing that dish.
- **Intent 36:** "Check menu" names no restaurant, so Genie asked what the user wanted instead of opening a menu.

The scorer was left unchanged for intents 04 and 26, so the numbers above are not adjusted for them.

---

## Walkthrough Notes

1. **Why the confirmation ID lives in code (not just the prompt):**
   Prompts can be overridden by adversarial text or model mistakes. `preview_order` hashes the cart items, quantities, unit prices, restaurant, and delivery address into a SHA-256 `cart_hash` stored in `confirmations` with a 10-minute TTL. `place_order` locks that row with `SELECT ... FOR UPDATE`, re-validates ownership, expiry, unused state, `cart_hash` equality, opening hours, diet, allergens, and budget, and requires a stage-2 confirmation if total > ₹2,000. On top of that, the Genie agent omits `place_order` from its tool list until the user's current message is a plain yes, and that yes covers one confirmation ID only. If the model changes the cart and previews again, or receives the stage-2 ID for an order above ₹2,000, it has to stop and ask again.
2. **Ask versus act:**
   When a user's request is actionable and unambiguous (e.g., *"Something spicy under ₹300"*), Genie searches and proposes a concrete safe option. When a detail would change the order (e.g., *"Order food"*, *"Add the paneer one"* with two paneer dishes visible, or *"Make it two"* with multiple cart items), Genie asks one short clarifying question.
3. **One eval failure and the fix:**
   The first run scored 21/25. In intent 03 (*"a Jain-friendly thali or pav bhaji"*), Genie's search for "thali pav bhaji" returned nothing, because search only matched the whole phrase as one piece of text. The fix went into `services/search.ts`, not the prompt: every word must match, in any order, and commas separate alternatives. Dishes that match the search are now listed first. This helps external MCP clients as well as Genie. Together with clearer rules on when to ask and when to act, the next run scored 24/25 on the same intents.
4. **Dataset inspection & schema alignment:**
   The dataset in `data/` uses `price_inr` (rupees) and nullable `allergens` (`null` for incomplete allergen metadata). `db/seed.ts` converts `price_inr` to integer paise (`price * 100`) to match `ARCHITECTURE.md`, and `services/guardrails.ts` treats `null` allergens as unsafe whenever the user has any allergen configured. Restaurant `description` fields (which include prompt-injection traps) are stored in DB for testing and **stripped/omitted** from all MCP tool outputs and LLM context.