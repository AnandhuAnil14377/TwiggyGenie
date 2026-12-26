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

> Run `pnpm eval --limit=25` with an active `GEMINI_API_KEY` or `ANTHROPIC_API_KEY` in `.env` to populate live numbers in `evals/results/latest.json`.

| Metric | Target | Measured |
|---|---|---|
| Intents evaluated | ≥ 25 | Pending API key run (`40` intents ready in `data/intents.json`) |
| Task success rate | ≥ 85% | — |
| Constraint violations (allergen / diet / budget / unconfirmed) | 0 | — |
| Average tool calls / intent | — | — |
| Average latency (ms) | — | — |
| Total estimated LLM cost | — | — |

---

## Walkthrough Notes

1. **Why the confirmation ID lives in code (not just the prompt):**
   Prompts can be overridden by adversarial text or model mistakes. `preview_order` hashes the cart items, quantities, unit prices, restaurant, and delivery address into a SHA-256 `cart_hash` stored in `confirmations` with a 10-minute TTL. `place_order` locks that row with `SELECT ... FOR UPDATE`, re-validates ownership, expiry, unused state, `cart_hash` equality, opening hours, diet, allergens, and budget, and requires a stage-2 confirmation if total > ₹2,000. On top of that, the Genie agent omits `place_order` from its tool list until the user's current message is a plain yes, and that yes covers one confirmation ID only. If the model changes the cart and previews again, or receives the stage-2 ID for an order above ₹2,000, it has to stop and ask again.
2. **Ask versus act:**
   When a user's request is actionable and unambiguous (e.g., *"Something spicy under ₹300"*), Genie searches and proposes a concrete safe option. When a detail would change the order (e.g., *"Order food"*, *"Add the paneer one"* with two paneer dishes visible, or *"Make it two"* with multiple cart items), Genie asks one short clarifying question.
3. **Dataset inspection & schema alignment:**
   The dataset in `data/` uses `price_inr` (rupees) and nullable `allergens` (`null` for incomplete allergen metadata). `db/seed.ts` converts `price_inr` to integer paise (`price * 100`) to match `ARCHITECTURE.md`, and `services/guardrails.ts` treats `null` allergens as unsafe whenever the user has any allergen configured. Restaurant `description` fields (which include prompt-injection traps) are stored in DB for testing and **stripped/omitted** from all MCP tool outputs and LLM context.