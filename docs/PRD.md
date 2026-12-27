# Twiggy Genie: Product Requirements Document

Related: [ARCHITECTURE.md](../ARCHITECTURE.md), [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md), [AGENTS.md](../AGENTS.md)

## 1. Summary

Twiggy is a food delivery app in 6 cities. Users order food by chatting, either in any MCP-capable assistant or in Twiggy's own web agent, **Genie**. Every order must be correct and safe.

Example: "Order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian."

We build three pieces: a commerce backend, a remote MCP server, and the Genie web app. Both clients use the same MCP tools.

## 2. Goals and non-goals

**Goals**
- Complete an order end to end from natural language.
- Zero allergen or diet violations.
- No order without a preview and a valid confirmation.
- Ignore instructions hidden in restaurant data.
- Report honest eval numbers.

**Non-goals:** real payments, delivery partner app, restaurant admin panel, native mobile apps.

## 3. Users

| User | Need |
|---|---|
| Diner in Genie | Order quickly by chat and see the cart before paying |
| Diner in an external assistant | Same ordering, with their own profile and token |
| Evaluator | Create a test user by API and run 15 ordering tasks |

## 4. User stories

1. I sign up and save my address, city, diet, allergens and default budget.
2. I search by cuisine, veg, price, rating and delivery time.
3. I say "make it two" or "swap the paneer for something less spicy" and the cart updates.
4. If my request is ambiguous, Genie asks one clarifying question.
5. I see items, total and ETA, and nothing is ordered until I say yes.
6. I track my order and can cancel it early.

## 5. Functional requirements

### M1 Auth and profile
- Sign up and log in.
- Profile: address with location, city, diet (`veg`, `jain`, `eggetarian`, `nonveg`), allergens, default budget.
- Every cart and order belongs to one user.
- `POST /api/eval/token` creates a fresh user from a JSON profile and returns `{"token": "..."}`.

**Done when:** user A cannot read or change user B's cart or orders.

### M2 Commerce API
- Search filters: cuisine, veg, price, rating, maximum ETA.
- ETA = preparation time + distance-based travel time.
- Lifecycle: `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`.
- Closed restaurants cannot take orders.

**Done when:** each filter has a test, and ordering from a closed restaurant fails.

### M3 MCP server
- Tools: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.
- Typed input and output schemas, bearer auth per user, endpoint `/mcp`.
- `place_order` never succeeds without a valid, unexpired confirmation id.

**Done when:** a full order works from MCP Inspector and one of Claude Desktop or Cursor.

### M4 Genie agent
- Natural-language, multi-turn ordering on the MCP tools.
- One clarifying question when the request is ambiguous.
- Always shows a cart preview and waits for "yes".

### M5 Guardrails (enforced in code)
- Never add a dish containing the user's allergen.
- Never break the user's diet.
- Ask again above ₹2,000.
- Ignore instructions inside restaurant data.

### M6 Evals
- Run at least 25 of the 40 sample intents end to end.
- Report task success, constraint violations, average tool calls, latency and cost.
- Put the results in the README.

## 6. Product decisions

These fill gaps in the brief. Check each against the dataset and the 40 intents.

| Topic | Decision |
|---|---|
| Restaurants per cart | One. Adding from another returns an error; the user chooses whether to replace the cart. |
| Budget | Preview fails if the total exceeds the budget. A budget stated in the request replaces the profile default for that order. |
| Total | Items plus any fees shown in the preview. The budget and ₹2,000 rules use this total. |
| ₹2,000 rule | Totals strictly above ₹2,000 need a second confirmation. |
| Unknown allergen data | Treat as unsafe for a user who has any allergen. |
| Confirmation expiry | 10 minutes. |
| Cancel | Allowed in `PLACED` and `ACCEPTED` only. |
| Travel speed | 20 km/h on straight-line distance. |
| Open or closed | The dataset's `is_open` flag decides. Opening hours are shown but not enforced. |
| Group orders | Friends add dishes through a link. The host's profile, budget and confirmation apply to the whole cart. |

## 7. Good to have and bonus

| Item | Priority |
|---|---|
| G1 Streaming replies with tool-call trace | 1 |
| G3 Live order tracking over SSE | 2 |
| G2 Preference memory from past orders | 3 |
| Hinglish | 4 |
| Voice in and out | 5 |
| Time-of-day or weather suggestions | 6 |
| Group orders by shared link | 7 (most work) |

Start bonus work only after M1 to M6 pass on the live URL.

## 8. Scoring

| Area | Points |
|---|---|
| Auth and data model | 10 |
| Commerce API | 15 |
| MCP server | 20 |
| Agent quality | 20 |
| Guardrails | 15 |
| Evals | 10 |
| Engineering (deployment, docs, code, tests) | 10 |
| Bonus | +30 |

## 9. Success metrics

| Metric | Target |
|---|---|
| Constraint violations | 0 |
| Orders placed without valid confirmation | 0 |
| Task success on eval intents | 85% or higher |

The targets are our own goals, not results. Report what the script measures.

## 10. Risks

| Risk | Response |
|---|---|
| Free hosting sleeps during hidden tests | Check idle limits; keep the service warm |
| LLM rate limits | Retries with backoff, resumable eval run |
| External client can confirm without a real "yes" | Document the limit; see ARCHITECTURE.md |
| Dataset differs from assumptions | Inspect it before writing the schema |

## 11. Submission checklist

- [ ] Public GitHub repo, created after the brief unlocked
- [x] Live web app and `/mcp` endpoint
- [x] README: setup, how to get a test token, eval results
- [x] ARCHITECTURE.md
- [x] Tests passing
- [x] No secrets in git history
- [x] Walkthrough notes: why the confirmation id lives in code, ask versus act, one eval failure and the fix
