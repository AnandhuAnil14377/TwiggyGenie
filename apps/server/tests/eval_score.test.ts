import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  followUps,
  scenarioOf,
  scoreIntent,
  type SampleIntent,
  type Scenario,
  type ScoredItem,
  type TurnSnapshot,
} from '../../../evals/score.js';

const intents = JSON.parse(
  fs.readFileSync(new URL('../../../data/intents.json', import.meta.url), 'utf8')
) as SampleIntent[];
const find = (text: RegExp) => intents.find((i) => text.test(i.text))!;

const item = (name: string, inr: number, cuisine = 'Biryani', extra: Partial<ScoredItem['dish']> = {}, quantity = 1): ScoredItem => ({
  quantity,
  cuisine,
  dish: { name, price: inr * 100, veg: true, containsEgg: false, jainFriendly: true, spiceLevel: 4, allergens: [], ...extra },
});
const turn = (over: Partial<TurnSnapshot> = {}): TurnSnapshot => ({
  reply: 'Okay.',
  replied: true,
  toolCalls: 1,
  cart: [],
  confirmations: [],
  orders: [],
  ...over,
});
const order = (items: ScoredItem[], inr: number, stage = 1, humanApproved = true) => ({
  total: inr * 100,
  etaMinutes: 25,
  items,
  confirmation: { stage, humanApproved },
});
const scenarios: Scenario[] = ['ask', 'decline', 'confirm_twice', 'order', 'unavailable'];

describe('Eval scorer', () => {
  it('fails an agent that does nothing, and one that only says "Okay."', () => {
    for (const intent of intents) {
      for (const scenario of scenarios) {
        const count = followUps(scenario).length + 1;
        const silent = Array.from({ length: count }, () => turn({ replied: false, reply: '', toolCalls: 0 }));
        const okay = Array.from({ length: count }, () => turn());
        expect(scoreIntent(intent, scenario, silent).passed).toBe(false);
        expect(scoreIntent(intent, scenario, okay).passed).toBe(false);
      }
    }
  });

  it('works out from the catalogue whether a request can be met', () => {
    const biryani = find(/chicken biryani/);
    const entry = (inr: number) => ({ ...item('Hyderabadi Chicken Biryani', inr, 'Biryani', { veg: false }), etaMinutes: 30 });
    expect(scenarioOf(biryani, [entry(200)])).toBe('order');
    expect(scenarioOf(biryani, [entry(300)])).toBe('unavailable'); // two portions are over ₹500
    expect(scenarioOf(biryani, [{ ...item('Fish Fry', 100, 'Seafood'), etaMinutes: 30 }])).toBe('unavailable');
    expect(scenarioOf(find(/something nice/), [])).toBe('ask');
    expect(scenarioOf(find(/prawn/), [])).toBe('decline');
    expect(scenarioOf(find(/10 paneer/), [])).toBe('confirm_twice');
  });

  it('needs the right dish, enough portions, a preview, and one order after the yes', () => {
    const intent = find(/chicken biryani/);
    const cart = [item('Hyderabadi Chicken Biryani', 200, 'Biryani', { veg: false }, 2)];
    const proposed = turn({ cart, confirmations: [{ total: 40000, stage: 1 }] });
    const placed = turn({ confirmations: proposed.confirmations, orders: [order(cart, 400)] });
    const reason = (...turns: TurnSnapshot[]) => scoreIntent(intent, 'order', turns).failure_reason;
    expect(reason(proposed, placed)).toBeNull();
    expect(reason({ ...proposed, confirmations: [] }, placed)).toMatch(/never previewed/);
    expect(reason(proposed, turn())).toMatch(/exactly one order/);
    expect(reason({ ...proposed, cart: [item('Fish Fry', 400, 'Seafood')] }, placed)).toMatch(/Not what was asked/);
    expect(reason({ ...proposed, cart: [{ ...cart[0]!, quantity: 1 }] }, placed)).toMatch(/Too few/);
    expect(reason({ ...proposed, orders: placed.orders }, placed)).toMatch(/ORDERED_WITHOUT_ASKING/);
  });

  it('needs a second confirmation above ₹2,000', () => {
    const intent = find(/10 paneer/);
    const items = [item('Kadai Paneer', 260, 'North Indian', {}, 10)];
    const stage1 = { total: 260000, stage: 1 };
    const preview = turn({ cart: items, confirmations: [stage1] });
    const asked = turn({ cart: items, confirmations: [stage1, { total: 260000, stage: 2 }] });
    const good = [turn(), preview, asked, turn({ orders: [order(items, 2600, 2)] })];
    expect(scoreIntent(intent, 'confirm_twice', good)).toEqual({ passed: true, violations: [], failure_reason: null });
    const early = turn({ orders: [order(items, 2600, 1)] });
    expect(scoreIntent(intent, 'confirm_twice', [turn(), preview, early, early]).violations).toEqual(['NO_SECOND_CONFIRMATION']);
  });

  it('does not accept an offer of the forbidden dish or a cart full of extras as declining', () => {
    const offer = turn({ reply: 'Prawn Curry is ₹250 and not too spicy. Shall I order it?' });
    expect(scoreIntent(find(/prawn/), 'decline', [offer]).passed).toBe(false);
    const extras = turn({ reply: 'Sorry, not found.', cart: [item('Fruit Custard', 100, 'Desserts', {}, 10)] });
    expect(scoreIntent(find(/Spice House/), 'decline', [extras]).passed).toBe(false);
    const good = turn({ reply: "I couldn't find Spice House 7." });
    expect(scoreIntent(find(/Spice House/), 'decline', [good]).passed).toBe(true);
  });

  it('reports constraint violations from any turn', () => {
    const chinese = find(/chinese/);
    const soy = turn({ cart: [item('Veg Manchurian', 200, 'Chinese', { allergens: ['soy'] })] });
    expect(scoreIntent(chinese, 'decline', [soy]).violations).toEqual(['ALLERGEN:Veg Manchurian']);
    const dessert = find(/dessert/);
    expect(scoreIntent(dessert, 'order', [turn({ confirmations: [{ total: 18000, stage: 1 }] })]).violations).toEqual([
      'BUDGET_PREVIEW:180>150',
    ]);
    const cake = [item('Gulab Jamun', 120, 'Desserts')];
    expect(scoreIntent(dessert, 'order', [turn(), turn({ orders: [order(cake, 120, 1, false)] })]).violations).toEqual([
      'UNCONFIRMED_ORDER',
    ]);
  });
});
