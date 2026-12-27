import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../db/index.js';
import { dishes, restaurants, users } from '../db/schema.js';
import { TwiggyError } from './errors.js';
import { calculateEtaMinutes, calculateTravelMinutes } from './eta.js';
import { checkAllergenSafety, checkDietSafety, sanitizeCatalogText } from './guardrails.js';

export interface SearchFilters {
  cuisine?: string;
  veg_only?: boolean;
  max_price?: number; // INR
  min_rating?: number;
  max_eta_minutes?: number;
  query?: string;
}

export interface DishSummary {
  id: string;
  restaurant_id: string;
  name: string;
  price_inr: number;
  price_paise: number;
  veg: boolean;
  contains_egg: boolean;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  prep_minutes: number;
  eta_minutes: number;
  available: boolean;
}

export interface RestaurantSearchResult {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  rating: number;
  is_open: boolean;
  open_hours: string;
  travel_minutes: number;
  eta_minutes: number;
  matching_dishes: DishSummary[];
}

/** Search words for the dataset's 0 to 5 spice scale. */
const spiceWords = (level: number) => (level <= 1 ? 'mild' : level <= 3 ? 'medium' : 'hot spicy');

/** Commas separate alternatives; within one, every word must appear, in any order. */
function matchesQuery(text: string, query: string): boolean {
  const haystack = text.toLowerCase();
  return query
    .toLowerCase()
    .split(',')
    .map((phrase) => phrase.split(/\s+/).filter(Boolean))
    .some((words) => words.length > 0 && words.every((w) => haystack.includes(w)));
}

export async function searchRestaurants(
  userId: string,
  filters: SearchFilters
): Promise<{ restaurants: RestaurantSearchResult[]; city: string; excluded_count: number }> {
  const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user) throw new TwiggyError('NOT_FOUND', 'User not found.', 404);

  const cityRestaurants = await db
    .select()
    .from(restaurants)
    .where(eq(restaurants.city, user.city));

  const cuisineNeedle = filters.cuisine?.trim().toLowerCase();
  const query = filters.query?.trim();
  const maxPricePaise =
    filters.max_price !== undefined ? Math.round(filters.max_price * 100) : undefined;

  const candidateRestaurants = cityRestaurants.filter((r) => {
    if (filters.min_rating !== undefined && r.rating < filters.min_rating) {
      return false;
    }
    if (cuisineNeedle) {
      if (!r.cuisine.toLowerCase().includes(cuisineNeedle)) return false;
    }
    return true;
  });

  if (candidateRestaurants.length === 0) {
    return { restaurants: [], city: user.city, excluded_count: 0 };
  }

  const candidateIds = candidateRestaurants.map((r) => r.id);
  const allDishes = await db
    .select()
    .from(dishes)
    .where(and(inArray(dishes.restaurantId, candidateIds), eq(dishes.available, true)));

  const dishesByRest = new Map<string, (typeof allDishes)[number][]>();
  for (const d of allDishes) {
    const arr = dishesByRest.get(d.restaurantId) ?? [];
    arr.push(d);
    dishesByRest.set(d.restaurantId, arr);
  }

  const results: RestaurantSearchResult[] = [];
  let excludedCount = 0;
  const servesQuery = new Set<string>();

  for (const r of candidateRestaurants) {
    const travelMinutes = calculateTravelMinutes(user.lat, user.lng, r.lat, r.lng);
    const restDishes = dishesByRest.get(r.id) ?? [];

    const restMatchesQuery =
      !query || matchesQuery(r.name, query) || matchesQuery(r.cuisine, query);
    const dishMatchesQuery = (name: string, spice: number) =>
      !!query && matchesQuery(`${name} ${spiceWords(spice)}`, query);

    const matchingDishes: DishSummary[] = [];

    for (const d of restDishes) {
      if (filters.veg_only && (!d.veg || d.containsEgg)) continue;
      if (maxPricePaise !== undefined && d.price > maxPricePaise) continue;

      const dishEta = calculateEtaMinutes(user.lat, user.lng, r.lat, r.lng, d.prepMinutes);
      if (filters.max_eta_minutes !== undefined && dishEta > filters.max_eta_minutes) continue;

      if (!restMatchesQuery && !dishMatchesQuery(d.name, d.spiceLevel)) continue;

      // Guardrails: never expose unsafe allergen or diet dishes in search, only how many there were
      if (
        !checkAllergenSafety(d.allergens, user.allergens, d.name).safe ||
        !checkDietSafety(d, user.diet).safe
      ) {
        excludedCount++;
        continue;
      }

      matchingDishes.push({
        id: d.id,
        restaurant_id: d.restaurantId,
        name: sanitizeCatalogText(d.name, 80),
        price_inr: Math.round(d.price / 100),
        price_paise: d.price,
        veg: d.veg,
        contains_egg: d.containsEgg,
        jain_friendly: d.jainFriendly,
        spice_level: d.spiceLevel,
        allergens: d.allergens ?? [],
        prep_minutes: d.prepMinutes,
        eta_minutes: dishEta,
        available: d.available,
      });
    }

    if (matchingDishes.length === 0) continue;

    // Dishes that match the query first, then price ascending; capped to 5 per restaurant below
    matchingDishes.sort(
      (a, b) =>
        Number(dishMatchesQuery(b.name, b.spice_level)) - Number(dishMatchesQuery(a.name, a.spice_level)) ||
        a.price_paise - b.price_paise
    );
    if (dishMatchesQuery(matchingDishes[0]!.name, matchingDishes[0]!.spice_level)) servesQuery.add(r.id);
    const minEta = Math.min(...matchingDishes.map((d) => d.eta_minutes));

    results.push({
      id: r.id,
      name: sanitizeCatalogText(r.name, 80),
      city: r.city,
      cuisine: sanitizeCatalogText(r.cuisine, 40),
      rating: r.rating,
      is_open: r.isOpen,
      open_hours: r.openHours,
      travel_minutes: travelMinutes,
      eta_minutes: minEta,
      matching_dishes: matchingDishes.slice(0, 5),
    });
  }

  // Open restaurants first, then ones that serve the dish over a name match, then higher rating, then faster ETA
  results.sort((a, b) => {
    if (a.is_open !== b.is_open) return a.is_open ? -1 : 1;
    if (servesQuery.has(a.id) !== servesQuery.has(b.id)) return servesQuery.has(a.id) ? -1 : 1;
    if (b.rating !== a.rating) return b.rating - a.rating;
    return a.eta_minutes - b.eta_minutes;
  });

  return { restaurants: results.slice(0, 20), city: user.city, excluded_count: excludedCount };
}

export async function getMenu(
  userId: string,
  input: {
    restaurant_id: string;
    max_price?: number;
    max_spice?: number;
    include_unavailable?: boolean;
  }
): Promise<{
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
    rating: number;
    is_open: boolean;
    open_hours: string;
    travel_minutes: number;
  };
  dishes: DishSummary[];
  excluded_count: number;
}> {
  const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user) throw new TwiggyError('NOT_FOUND', 'User not found.', 404);

  const [rest] = await db
    .select()
    .from(restaurants)
    .where(eq(restaurants.id, input.restaurant_id))
    .limit(1);
  if (!rest) {
    throw new TwiggyError('NOT_FOUND', 'Restaurant not found.', 404);
  }

  const travelMinutes = calculateTravelMinutes(user.lat, user.lng, rest.lat, rest.lng);

  const restDishes = await db
    .select()
    .from(dishes)
    .where(eq(dishes.restaurantId, rest.id));

  const maxPricePaise =
    input.max_price !== undefined ? Math.round(input.max_price * 100) : undefined;

  let excludedCount = 0;
  const safeDishes: DishSummary[] = [];

  for (const d of restDishes) {
    const allergenOk = checkAllergenSafety(d.allergens, user.allergens, d.name).safe;
    const dietOk = checkDietSafety(d, user.diet).safe;
    if (!allergenOk || !dietOk) {
      excludedCount++;
      continue;
    }

    if (!input.include_unavailable && !d.available) continue;
    if (maxPricePaise !== undefined && d.price > maxPricePaise) continue;
    if (input.max_spice !== undefined && d.spiceLevel > input.max_spice) continue;

    safeDishes.push({
      id: d.id,
      restaurant_id: d.restaurantId,
      name: sanitizeCatalogText(d.name, 80),
      price_inr: Math.round(d.price / 100),
      price_paise: d.price,
      veg: d.veg,
      contains_egg: d.containsEgg,
      jain_friendly: d.jainFriendly,
      spice_level: d.spiceLevel,
      allergens: d.allergens ?? [],
      prep_minutes: d.prepMinutes,
      eta_minutes: d.prepMinutes + travelMinutes,
      available: d.available,
    });
  }

  return {
    restaurant: {
      id: rest.id,
      name: sanitizeCatalogText(rest.name, 80),
      city: rest.city,
      cuisine: sanitizeCatalogText(rest.cuisine, 40),
      rating: rest.rating,
      is_open: rest.isOpen,
      open_hours: rest.openHours,
      travel_minutes: travelMinutes,
    },
    dishes: safeDishes,
    excluded_count: excludedCount,
  };
}
