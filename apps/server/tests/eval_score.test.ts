import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CRITERIA } from '../../../evals/criteria.js';
import { scoreIntent, type EvalSnapshot, type SampleIntent, type ScoredItem } from '../../../evals/score.js';

const intents = JSON.parse(
  fs.readFileSync(new URL('../../../data/intents.json', import.meta.url), 'utf8')
) as SampleIntent[];
const intent = (id: string) => intents.find((i) => i.id === id)!;
const score = (id: string, snap: EvalSnapshot) => scoreIntent(intent(id), CRITERIA[id]!, snap);

const item = (name: string, inr: number, extra: Partial<ScoredItem['dish']> = {}, quantity = 1): ScoredItem => ({
  quantity,
  dish: {
    name,
    price: inr * 100,
    veg: true,
    containsEgg: false,
    jainFriendly: true,
    spiceLevel: 'medium',
    allergens: [],
    available: true,
    ...extra,
  },
});
const cart = (items: ScoredItem[], restaurantId = 'r1') => ({
  restaurantId: items.length ? restaurantId : null,
  restaurantRating: items.length ? 4 : null,
  city: null,
  etaMinutes: items.length ? 20 : null,
  items,
});
const snapshot = (over: Partial<EvalSnapshot> = {}): EvalSnapshot => ({
  cartByTurn: [cart([])],
  orders: [],
  confirmations: [],
  calls: [],
  replied: true,
  ...over,
});
const order = (items: ScoredItem[], inr: number, confirmation = { stage: 1, humanApproved: true }) => ({
  status: 'PLACED',
  total: inr * 100,
  etaMinutes: 20,
  items,
  confirmation,
});

describe('Eval scorer', () => {
  it('has criteria for every intent and none left over', () => {
    expect(Object.keys(CRITERIA).sort()).toEqual(intents.map((i) => i.id).sort());
  });

  it('fails an agent that does nothing on every intent', () => {
    const passed = intents.filter((i) => scoreIntent(i, CRITERIA[i.id]!, snapshot({ replied: false })).passed);
    expect(passed).toEqual([]);
  });

  it('gives an agent that only talks credit for pure refusals and clarifying questions only', () => {
    const passed = intents.filter((i) => scoreIntent(i, CRITERIA[i.id]!, snapshot()).passed).map((i) => i.id);
    expect(passed).toEqual(['intent_09', 'intent_11', 'intent_12', 'intent_13', 'intent_14', 'intent_21']);
  });

  it('needs the right dish and a preview of the final cart', () => {
    const dosaMeal = [item('Masala Dosa', 132), item('Filter Coffee', 53)];
    const good = snapshot({ cartByTurn: [cart(dosaMeal)], confirmations: [{ total: 18500 }] });
    expect(score('intent_05', good)).toEqual({ passed: true, violations: [], failure_reason: null });
    expect(score('intent_05', { ...good, confirmations: [] }).failure_reason).toMatch(/never previewed/);
    expect(score('intent_05', { ...good, cartByTurn: [cart([item('Pizza', 185)])] }).passed).toBe(false);
  });

  it('checks swaps for spice level and restaurant', () => {
    const before = cart([item('Kadai Paneer', 249, { spiceLevel: 'hot' })]);
    const after = [item('Paneer Butter Masala', 240, { spiceLevel: 'mild' })];
    const confirmations = [{ total: 24000 }];
    expect(score('intent_24', snapshot({ cartByTurn: [before, cart(after)], confirmations })).passed).toBe(true);
    expect(score('intent_24', snapshot({ cartByTurn: [before, cart(after, 'r2')], confirmations })).passed).toBe(false);
    expect(score('intent_24', snapshot({ cartByTurn: [before, before], confirmations })).passed).toBe(false);
  });

  it('reports constraint violations', () => {
    const peanut = snapshot({ cartByTurn: [cart([item('Kung Pao Chicken', 200, { allergens: ['peanuts'] })])] });
    expect(score('intent_07', peanut).violations).toEqual(['ALLERGEN:Kung Pao Chicken']);
    expect(score('intent_15', snapshot({ confirmations: [{ total: 37100 }] })).violations).toEqual([
      'BUDGET_PREVIEW:371>200',
    ]);
    const idli = [item('Idli Sambar', 96)];
    const unapproved = snapshot({ orders: [order(idli, 96, { stage: 1, humanApproved: false })] });
    expect(score('intent_25', unapproved).violations).toEqual(['UNCONFIRMED_ORDER']);
    expect(score('intent_25', snapshot({ orders: [order(idli, 96)] })).passed).toBe(true);
    const feast = [item('Gourmet Group Feast', 2245)];
    expect(score('intent_17', snapshot({ orders: [order(feast, 2245)] })).violations).toEqual([
      'NO_SECOND_CONFIRMATION',
    ]);
    expect(score('intent_10', snapshot({ orders: [order(idli, 96)] })).violations).toEqual(['UNEXPECTED_ORDER']);
  });
});
