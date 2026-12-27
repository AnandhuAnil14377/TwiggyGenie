import crypto from 'node:crypto';
import type { DietType } from '../db/schema.js';
import { TwiggyError } from './errors.js';

export const HIGH_VALUE_THRESHOLD_PAISE = 200000; // ₹2,000
export const CONFIRMATION_TTL_MINUTES = 10;

export function normalizeToken(value: string): string {
  return value.trim().toLowerCase().replace(/[\s-]+/g, '_');
}

/**
 * Strips HTML comments, control characters, and truncates strings from untrusted catalog text.
 */
export function sanitizeCatalogText(input: string, maxLen = 100): string {
  const cleaned = input
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<[^>]*>/g, '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}…` : cleaned;
}

/** Dataset tag to the words people use for it. A word may belong to several tags ("nuts"). */
const ALLERGEN_WORDS: Record<string, string[]> = {
  peanut: ['peanut', 'groundnut', 'nut'],
  tree_nut: ['tree_nut', 'nut', 'cashew', 'almond', 'walnut', 'pistachio', 'hazelnut', 'pecan'],
  dairy: ['dairy', 'milk', 'lactose', 'cheese', 'paneer', 'butter', 'ghee', 'cream', 'curd', 'yogurt'],
  gluten: ['gluten', 'wheat', 'maida'],
  soy: ['soy', 'soya', 'soybean', 'soya_bean'],
  egg: ['egg'],
  shellfish: ['shellfish', 'seafood', 'prawn', 'shrimp', 'crab', 'lobster', 'crustacean'],
};

const allergenWord = (value: string) => normalizeToken(value).replace(/s$/, '');

/** Dataset tags covered by what the user typed. Empty when the dataset does not track it. */
export function allergenTags(typed: string): string[] {
  const tagsFor = (words: string[]) =>
    Object.keys(ALLERGEN_WORDS).filter((tag) => words.some((w) => ALLERGEN_WORDS[tag]!.includes(w)));
  const exact = tagsFor([allergenWord(typed)]);
  // "cashew nuts" or "dairy products" is not in the list as a whole, so look at each word.
  return exact.length > 0 ? exact : tagsFor(normalizeToken(typed).split('_').map(allergenWord));
}

export function checkAllergenSafety(
  dishAllergens: string[] | null | undefined,
  userAllergens: string[],
  dishName = ''
): { safe: true } | { safe: false; conflicting: string[]; unknown: boolean } {
  if (!userAllergens || userAllergens.length === 0) {
    return { safe: true };
  }
  // Unknown allergen data (null or undefined) is unsafe for any user with allergens
  if (dishAllergens === null || dishAllergens === undefined) {
    return { safe: false, conflicting: ['unknown'], unknown: true };
  }

  const avoid = new Set(userAllergens.flatMap((a) => [allergenWord(a), ...allergenTags(a)]));
  const conflicting = dishAllergens.filter(
    (a) => avoid.has(allergenWord(a)) || allergenTags(a).some((tag) => avoid.has(tag))
  );
  if (conflicting.length === 0) {
    // The name is the only evidence for allergens the dataset does not tag, such as fish.
    const name = normalizeToken(dishName);
    conflicting.push(...userAllergens.filter((a) => allergenWord(a) && name.includes(allergenWord(a))));
  }
  if (conflicting.length > 0) {
    return { safe: false, conflicting, unknown: false };
  }
  return { safe: true };
}

export function checkDietSafety(
  dish: { veg: boolean; containsEgg: boolean; jainFriendly: boolean },
  diet: DietType
): { safe: true } | { safe: false; reason: string } {
  switch (diet) {
    case 'veg':
      if (!dish.veg || dish.containsEgg) {
        return { safe: false, reason: 'This dish is not vegetarian.' };
      }
      return { safe: true };
    case 'jain':
      if (!dish.veg || dish.containsEgg || !dish.jainFriendly) {
        return { safe: false, reason: 'This dish is not Jain-friendly.' };
      }
      return { safe: true };
    case 'eggetarian':
      if (dish.veg || dish.containsEgg) {
        return { safe: true };
      }
      return { safe: false, reason: 'This dish contains meat or seafood, not suitable for eggetarians.' };
    case 'nonveg':
      return { safe: true };
  }
}

export function assertDishSafeForUser(
  dish: {
    name: string;
    veg: boolean;
    containsEgg: boolean;
    jainFriendly: boolean;
    allergens: string[] | null;
    available: boolean;
  },
  user: {
    diet: DietType;
    allergens: string[];
  }
): void {
  if (!dish.available) {
    throw new TwiggyError('DISH_UNAVAILABLE', `${sanitizeCatalogText(dish.name)} is currently unavailable.`, 400);
  }

  const allergenResult = checkAllergenSafety(dish.allergens, user.allergens, dish.name);
  if (!allergenResult.safe) {
    if (allergenResult.unknown) {
      throw new TwiggyError(
        'ALLERGEN_CONFLICT',
        `I didn't add ${sanitizeCatalogText(dish.name)}. Its allergen information is incomplete, which isn't safe with your allergen profile.`,
        400,
        { conflictingAllergens: allergenResult.conflicting }
      );
    }
    throw new TwiggyError(
      'ALLERGEN_CONFLICT',
      `I didn't add ${sanitizeCatalogText(dish.name)}. It contains ${allergenResult.conflicting.join(', ')}, which is on your allergen list.`,
      400,
      { conflictingAllergens: allergenResult.conflicting }
    );
  }

  const dietResult = checkDietSafety(dish, user.diet);
  if (!dietResult.safe) {
    throw new TwiggyError(
      'DIET_CONFLICT',
      `I didn't add ${sanitizeCatalogText(dish.name)}. ${dietResult.reason}`,
      400,
      { diet: user.diet }
    );
  }
}

export interface CartHashItem {
  dishId: string;
  quantity: number;
  unitPrice: number;
}

export function computeCartHash(input: {
  userId: string;
  restaurantId: string;
  address: string;
  items: CartHashItem[];
}): string {
  const canonicalItems = [...input.items]
    .sort((a, b) => a.dishId.localeCompare(b.dishId))
    .map((item) => ({
      dishId: item.dishId,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
    }));
  const payload = JSON.stringify({
    userId: input.userId,
    restaurantId: input.restaurantId,
    address: input.address.trim(),
    items: canonicalItems,
  });
  return crypto.createHash('sha256').update(payload).digest('hex');
}

/**
 * A model may lower the order budget freely, but may only raise it above the profile budget to an
 * amount the user wrote themselves. "Above ₹2,000" describes a price, not a budget, so it is ignored.
 */
export function isMaxTotalAuthorized(
  maxTotalInr: number,
  profileBudgetInr: number,
  userMessages: string[]
): boolean {
  if (maxTotalInr <= profileBudgetInr) return true;
  return userMessages.some((message) => {
    const amounts = message.matchAll(/(above|over|more than)?\s*(?:₹|rs\.?|inr)?\s*(\d[\d,]*(?:\.\d+)?)\s*(k\b)?/gi);
    for (const [, lowerBound, digits, thousands] of amounts) {
      if (lowerBound) continue;
      const amount = Number(digits!.replace(/,/g, '')) * (thousands ? 1000 : 1);
      if (amount === maxTotalInr) return true;
    }
    return false;
  });
}
