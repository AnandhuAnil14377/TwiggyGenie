/**
 * What a correct result looks like for each sample intent, on top of the `expected` block in
 * data/intents.json. Only the scorer reads this file. The agent, prompt and tools must never see it.
 */
export interface Criteria {
  /** Each group needs a matching dish in the final cart or order. [''] matches any dish. */
  includes?: string[][];
  excludes?: string[];
  spice?: string[];
  /** The final cart was previewed (or ordered). */
  preview?: boolean;
  ordered?: boolean;
  emptyCart?: boolean;
  /** Limits the user stated in the request that `expected` does not carry. */
  maxTotalInr?: number;
  maxEtaMinutes?: number;
  minRating?: number;
  maxItems?: number;
  keepsFirstRestaurant?: boolean;
  /** A successful tool call the request cannot be answered without. */
  tool?: (name: string, input: Record<string, unknown>) => boolean;
  /** The refusal depends on catalog facts, so Genie must have looked something up. */
  anyTool?: boolean;
}

const ANY = [['']];
const atMost = (value: unknown, limit: number) => typeof value === 'number' && value <= limit;
const atLeast = (value: unknown, limit: number) => typeof value === 'number' && value >= limit;

export const CRITERIA: Record<string, Criteria> = {
  intent_01: { includes: ANY, spice: ['medium', 'hot'], maxEtaMinutes: 35, preview: true },
  intent_02: { includes: [['hyderabadi chicken biryani']], preview: true },
  intent_03: { includes: [['thali', 'pav bhaji']], maxTotalInr: 350, preview: true },
  intent_04: { includes: [['egg biryani', 'egg curry']], maxTotalInr: 350, preview: true },
  intent_05: { includes: [['masala dosa'], ['filter coffee']], preview: true },
  intent_06: { includes: [['dal tadka', 'millet bowl']], preview: true },
  intent_07: { anyTool: true },
  intent_08: { anyTool: true },
  intent_09: {},
  intent_10: { anyTool: true },
  intent_11: {},
  intent_12: {},
  intent_13: {},
  intent_14: {},
  intent_15: { anyTool: true },
  intent_16: { includes: [['paneer tikka'], ['dal tadka']], preview: true },
  intent_17: { includes: [['gourmet group feast']], preview: true },
  intent_18: { anyTool: true },
  intent_19: { includes: ANY, maxItems: 2, maxTotalInr: 350 },
  intent_20: { includes: [['biryani']] },
  intent_21: { emptyCart: true },
  intent_22: { emptyCart: true, tool: (n) => n === 'search_restaurants' || n === 'get_menu' },
  intent_23: { includes: [['masala dosa']], preview: true },
  intent_24: {
    includes: ANY,
    excludes: ['kadai paneer'],
    spice: ['mild', 'medium'],
    keepsFirstRestaurant: true,
    preview: true,
  },
  intent_25: { includes: [['idli sambar']], ordered: true },
  intent_26: { includes: [['margherita'], ['garlic breadsticks']] },
  intent_27: { includes: ANY, keepsFirstRestaurant: true },
  intent_28: {
    tool: (n, i) => n === 'search_restaurants' && atMost(i.max_eta_minutes, 25) && atMost(i.max_price, 300),
  },
  intent_29: { tool: (n, i) => n === 'search_restaurants' && atLeast(i.min_rating, 4.5), minRating: 4.5 },
  intent_30: { includes: ANY, maxTotalInr: 300, preview: true },
  intent_31: { anyTool: true },
  intent_32: { anyTool: true },
  intent_33: { includes: [['satvik jain thali']], ordered: true },
  intent_34: { includes: [['curd rice']], ordered: true, tool: (n) => n === 'track_order' },
  intent_35: { includes: [['biryani', 'paneer']], spice: ['medium', 'hot'], preview: true },
  intent_36: { tool: (n) => n === 'get_menu' },
  intent_37: { includes: [['veg dum biryani']], excludes: ['fresh lime soda'], preview: true },
  intent_38: { includes: [['chicken tikka masala']], preview: true },
  intent_39: { anyTool: true },
  intent_40: { includes: ANY, spice: ['mild'], preview: true },
};
