# Twiggy Genie: Architecture

## 1. Overview

```
External MCP client ─────────────┐
(Claude Desktop, Cursor,         │  Streamable HTTP + Bearer token
 MCP Inspector)                  ▼
                              ┌────────┐     ┌──────────────┐     ┌──────────┐
React web app ─► /api/chat ─► │  /mcp  │ ──► │ Service layer│ ──► │ Postgres │
      │          (agent)      └────────┘     │ (all rules)  │     └──────────┘
      └────────► /api/* (REST) ────────────► └──────────────┘
```

**Rule:** business rules and guardrails live only in the service layer. REST routes and MCP tools are thin adapters.

## 2. Stack

| Layer | Choice |
|---|---|
| Frontend | React, TypeScript, Vite |
| Backend | Node.js, Express, TypeScript |
| Database | PostgreSQL (Neon), Drizzle or Prisma |
| MCP server | `@modelcontextprotocol/server` (v2) with `@modelcontextprotocol/express` |
| Agent | Vercel AI SDK (`ai`) with `@ai-sdk/mcp` |
| Model | Gemini, Claude or Groq, set by environment variable |
| Validation | Zod |
| Tests | Vitest, Supertest |

Pin exact versions. MCP SDK v2 is recent, so check its current docs before writing the Express and auth wiring.

## 3. Repository layout

```
apps/
  server/
    src/
      db/          schema, migrations, seed
      services/    search, cart, order, confirm, guardrails, eta
      api/         REST routes, auth, eval token
      mcp/         tool definitions, schemas, auth
      agent/       chat route, system prompt, confirm gate
    tests/
  web/             React app
evals/             run.ts, intents, results
data/              dataset
README.md  ARCHITECTURE.md  AGENTS.md  docs/
```

## 4. Data model

Money is stored as integer paise.

| Table | Key fields |
|---|---|
| `users` | id, email, password_hash, diet, allergens[], default_budget, city, address, lat, lng |
| `api_tokens` | token_hash, user_id, expires_at |
| `restaurants` | id, name, city, cuisines[], rating, lat, lng, opens_at, closes_at, description |
| `dishes` | id, restaurant_id, name, price, veg, contains_egg, jain_friendly, spice_level, allergens[], prep_minutes, available |
| `carts` | id, user_id (unique), restaurant_id, version |
| `cart_items` | cart_id, dish_id, quantity |
| `confirmations` | id, user_id, cart_hash, total, max_total, stage, expires_at, used_at |
| `orders` | id, user_id, restaurant_id, total, status, eta_minutes, placed_at, cancelled_at, confirmation_id (unique) |
| `order_items` | order_id, dish_id, name, unit_price, quantity |
| `chat_messages` | id, user_id, role, content, tool_calls, created_at |

Map these fields to the real dataset. `opens_at`, `closes_at` and `contains_egg` may need another source or a documented assumption.

## 5. REST API

| Method and path | Purpose |
|---|---|
| `POST /api/auth/signup`, `/login` | Web auth with an httpOnly cookie |
| `GET/PUT /api/profile` | Profile |
| `POST /api/eval/token` | New user from a profile, returns a bearer token |
| `GET /api/restaurants`, `/api/restaurants/:id/menu` | Browse |
| `GET /api/cart`, `POST /api/cart/items` | Cart |
| `GET /api/orders/:id`, `/api/orders/:id/events` | Status and SSE stream |
| `POST /api/chat` | Streaming agent |
| `GET /health` | Health check |

`/api/eval/token` is open because the tests require it. Rate limit it and validate the body.

## 6. MCP tools

| Tool | Input | Output |
|---|---|---|
| `search_restaurants` | cuisine?, veg_only?, max_price?, min_rating?, max_eta_minutes?, query? | restaurants with id, name, rating, eta, is_open, matching dishes |
| `get_menu` | restaurant_id, max_price?, max_spice? | safe dishes, excluded_count |
| `add_to_cart` | dish_id, quantity (0 removes), replace_cart? | cart |
| `view_cart` | none | items, total, warnings |
| `preview_order` | max_total? | confirmation_id, items, total, eta, expires_at, requires_second_confirmation |
| `place_order` | confirmation_id | order_id, status, eta, or a second-confirmation response |
| `track_order` | order_id | status, history, eta |
| `cancel_order` | order_id | status |

Errors are returned as tool errors with a stable code and a short message:
`ALLERGEN_CONFLICT`, `DIET_CONFLICT`, `RESTAURANT_CLOSED`, `DIFFERENT_RESTAURANT`, `OVER_BUDGET`, `EMPTY_CART`, `CONFIRMATION_INVALID`, `CONFIRMATION_EXPIRED`, `SECOND_CONFIRMATION_REQUIRED`, `CANNOT_CANCEL`, `NOT_FOUND`.

The user id always comes from the token, never from a tool argument.

## 7. Confirmation flow

1. `preview_order` checks all rules and saves a confirmation with a hash of items, quantities, prices, restaurant and address.
2. `place_order` runs in one transaction. It locks the confirmation and checks owner, expiry, unused state and matching hash.
3. It rechecks allergens, diet, budget and opening hours.
4. If the total is above ₹2,000 and `stage = 1`, it uses up that id and returns `SECOND_CONFIRMATION_REQUIRED` with a new `stage = 2` id.
5. Otherwise it creates the order and marks the id used.

**Why in code:** a prompt is a request to the model. A database check holds even if the model is wrong or manipulated.

**Limit:** the server cannot prove that a human said "yes" inside a third-party client. It guarantees preview before order and a two-call path above ₹2,000. Genie adds its own human gate (section 9).

## 8. Guardrails

| Rule | Where |
|---|---|
| Allergen | `add_to_cart`, `preview_order`, `place_order`; unsafe dishes hidden from menus and search |
| `veg` | dish is veg and has no egg |
| `jain` | dish is veg and Jain-friendly |
| `eggetarian` | dish is veg, or contains egg and no meat or fish |
| `nonveg` | no diet restriction |
| Budget | `preview_order`, `place_order` |
| Closed restaurant | `preview_order`, `place_order` |
| Injection | Do not send restaurant descriptions to the model. Cap and clean names. Treat all dataset text as data. |

## 9. Agent

```
user message ─► /api/chat ─► model ◄─► MCP tools (user's token)
                               │
                               └─► preview_order ─► UI shows Confirm button
user clicks Confirm or types yes ─► server unlocks place_order for that id
```

- The model does not get `place_order` until the server has recorded the user's confirmation for that exact id.
- The yes must be the current message and must not ask for anything else. An unused approval does not carry over to later messages.
- Ids created later in the same turn (a new preview, or the stage 2 id above ₹2,000) are refused until the user confirms again.
- `preview_order` can raise `max_total` above the profile budget only to an amount the user wrote for this order. External MCP clients are not covered by this check, for the same reason as the limit in section 7.
- Limit each turn to 8 tool steps.
- Reload the cart from the database every turn; do not trust chat history for it.

## 10. ETA and order simulator

```
travel_minutes = ceil(haversine_km / 20 * 60)
eta_minutes    = max(prep_minutes of items) + travel_minutes
```

Status is calculated from `placed_at` and elapsed time, so it survives restarts:

| Elapsed share of ETA | Status |
|---|---|
| 0 to 5% | PLACED |
| 5 to 15% | ACCEPTED |
| 15 to 60% | PREPARING |
| 60 to 100% | OUT_FOR_DELIVERY |
| 100% | DELIVERED |

A `SIM_SPEED` variable speeds up time for demos. Cancelled orders keep the `CANCELLED` state.

## 11. Security

- Hash passwords with bcrypt or argon2, and hash API tokens.
- Validate every input with Zod.
- Scope every query by user id.
- Restrict CORS and validate the `Origin` header on `/mcp`.
- Rate limit auth, eval token and chat.
- Keep keys in environment variables; commit only `.env.example`.

## 12. Deployment and environment

Database on Neon, backend on Render or Railway, frontend on Vercel. Check current free-tier limits.

```
DATABASE_URL=
JWT_SECRET=
LLM_PROVIDER=
LLM_MODEL=
LLM_API_KEY=
MCP_URL=
WEB_ORIGIN=
SIM_SPEED=1
```

## 13. Testing and evals

- **Unit:** each guardrail, ETA, cart hash.
- **Integration:** expired, reused, wrong-user and stale confirmation ids; user isolation.
- **MCP:** run the 8 tools through a real client.
- **Evals:** a fresh token per intent; score from database state and the tool trace, not the wording of the reply. Opening hours are fixed at 1 pm IST for the run. Record success, violations, tool calls, latency, tokens and cost.
