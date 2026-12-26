import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../db/index.js';
import { dishes, restaurants, users, type SpiceLevel } from '../db/schema.js';
import { TwiggyError } from './errors.js';
import { calculateEtaMinutes, calculateTravelMinutes, isRestaurantOpen } from './eta.js';
import { checkAllergenSafety, checkDietSafety, sanitizeCatalogText } from './guardrails.js';

export interface SearchFilters {
  cuisine?: string;
  veg_only?: boolean;
  max_price?: number; // INR
  min_rating?: number;
  max_eta_minutes?: number;
  query?: string;
  now?: Date;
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
  spice_level: SpiceLevel;
  allergens: string[];
  prep_minutes: number;
  eta_minutes: number;
  available: boolean;
}

export interface RestaurantSearchResult {
  id: string;
  name: string;
  city: string;
  area: string;
  cuisines: string[];
  rating: number;
  is_open: boolean;
  opens_at: string;
  closes_at: string;
  travel_minutes: number;
  eta_minutes: number;
  matching_dishes: DishSummary[];
}

const SPICE_RANK: Record<SpiceLevel, number> = {
  mild: 1,
  medium: 2,
  hot: 3,
};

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
): Promise<{ restaurants: RestaurantSearchResult[]; city: string }> {
  const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user) throw new TwiggyError('NOT_FOUND', 'User not found.', 404);

  const now = filters.now ?? new Date();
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
      const matchesCuisine = r.cuisines.some((c) => c.toLowerCase().includes(cuisineNeedle));
      if (!matchesCuisine) return false;
    }
    return true;
  });

  if (candidateRestaurants.length === 0) {
    return { restaurants: [], city: user.city };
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

  for (const r of candidateRestaurants) {
    const isOpen = isRestaurantOpen(r.opensAt, r.closesAt, now);
    const travelMinutes = calculateTravelMinutes(user.lat, user.lng, r.lat, r.lng);
    const restDishes = dishesByRest.get(r.id) ?? [];

    const restMatchesQuery =
      !query || matchesQuery(r.name, query) || r.cuisines.some((c) => matchesQuery(c, query));
    const dishMatchesQuery = (d: { name: string }, spice: string) =>
      !!query && matchesQuery(`${d.name} ${spice}`, query);

    const matchingDishes: DishSummary[] = [];

    for (const d of restDishes) {
      // Guardrails: never expose unsafe allergen or diet dishes in search
      if (!checkAllergenSafety(d.allergens, user.allergens).safe) continue;
      if (!checkDietSafety(d, user.diet).safe) continue;

      if (filters.veg_only && (!d.veg || d.containsEgg)) continue;
      if (maxPricePaise !== undefined && d.price > maxPricePaise) continue;

      const dishEta = calculateEtaMinutes(user.lat, user.lng, r.lat, r.lng, d.prepMinutes);
      if (filters.max_eta_minutes !== undefined && dishEta > filters.max_eta_minutes) continue;

      if (!restMatchesQuery && !dishMatchesQuery(d, d.spiceLevel)) continue;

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

    // Dishes that match the query first, then price ascending; capped to 6 per restaurant below
    matchingDishes.sort(
      (a, b) =>
        Number(dishMatchesQuery(b, b.spice_level)) - Number(dishMatchesQuery(a, a.spice_level)) ||
        a.price_paise - b.price_paise
    );
    const minEta = Math.min(...matchingDishes.map((d) => d.eta_minutes));

    results.push({
      id: r.id,
      name: sanitizeCatalogText(r.name, 80),
      city: r.city,
      area: sanitizeCatalogText(r.area, 60),
      cuisines: r.cuisines.map((c) => sanitizeCatalogText(c, 40)),
      rating: r.rating,
      is_open: isOpen,
      opens_at: r.opensAt,
      closes_at: r.closesAt,
      travel_minutes: travelMinutes,
      eta_minutes: minEta,
      matching_dishes: matchingDishes.slice(0, 6),
    });
  }

  // Open restaurants first, then higher rating, then faster ETA
  results.sort((a, b) => {
    if (a.is_open !== b.is_open) return a.is_open ? -1 : 1;
    if (b.rating !== a.rating) return b.rating - a.rating;
    return a.eta_minutes - b.eta_minutes;
  });

  return { restaurants: results.slice(0, 15), city: user.city };
}

export async function getMenu(
  userId: string,
  input: {
    restaurant_id: string;
    max_price?: number;
    max_spice?: SpiceLevel;
    include_unavailable?: boolean;
    now?: Date;
  }
): Promise<{
  restaurant: {
    id: string;
    name: string;
    city: string;
    area: string;
    cuisines: string[];
    rating: number;
    is_open: boolean;
    opens_at: string;
    closes_at: string;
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

  const now = input.now ?? new Date();
  const isOpen = isRestaurantOpen(rest.opensAt, rest.closesAt, now);
  const travelMinutes = calculateTravelMinutes(user.lat, user.lng, rest.lat, rest.lng);

  const restDishes = await db
    .select()
    .from(dishes)
    .where(eq(dishes.restaurantId, rest.id));

  const maxPricePaise =
    input.max_price !== undefined ? Math.round(input.max_price * 100) : undefined;
  const maxSpiceRank = input.max_spice ? SPICE_RANK[input.max_spice] : undefined;

  let excludedCount = 0;
  const safeDishes: DishSummary[] = [];

  for (const d of restDishes) {
    const allergenOk = checkAllergenSafety(d.allergens, user.allergens).safe;
    const dietOk = checkDietSafety(d, user.diet).safe;
    if (!allergenOk || !dietOk) {
      excludedCount++;
      continue;
    }

    if (!input.include_unavailable && !d.available) continue;
    if (maxPricePaise !== undefined && d.price > maxPricePaise) continue;
    if (maxSpiceRank !== undefined && SPICE_RANK[d.spiceLevel] > maxSpiceRank) continue;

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
      area: sanitizeCatalogText(rest.area, 60),
      cuisines: rest.cuisines.map((c) => sanitizeCatalogText(c, 40)),
      rating: rest.rating,
      is_open: isOpen,
      opens_at: rest.opensAt,
      closes_at: rest.closesAt,
      travel_minutes: travelMinutes,
    },
    dishes: safeDishes,
    excluded_count: excludedCount,
  };
}
