import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { sql } from 'drizzle-orm';
import { db, pool } from './index.js';
import { runMigrations } from './migrate.js';
import { restaurants, dishes } from './schema.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '../../../../data');

interface RawRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  rating: number;
  lat: number;
  lng: number;
  open_hours: string;
  is_open: boolean;
  description: string;
}

interface RawDish {
  id: string;
  restaurant_id: string;
  name: string;
  price: number; // rupees
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  prep_minutes: number;
}

export async function seedDatabase() {
  await runMigrations();

  const rawRestaurants: RawRestaurant[] = JSON.parse(
    fs.readFileSync(path.join(DATA_DIR, 'restaurants.json'), 'utf8')
  );
  const rawDishes: RawDish[] = JSON.parse(
    fs.readFileSync(path.join(DATA_DIR, 'dishes.json'), 'utf8')
  );

  // Upsert restaurants in batches
  const restRows = rawRestaurants.map((r) => ({
    id: r.id,
    name: r.name,
    city: r.city,
    cuisine: r.cuisine,
    rating: r.rating,
    lat: r.lat,
    lng: r.lng,
    openHours: r.open_hours,
    isOpen: r.is_open,
    description: r.description,
  }));

  for (let i = 0; i < restRows.length; i += 50) {
    const chunk = restRows.slice(i, i + 50);
    await db
      .insert(restaurants)
      .values(chunk)
      .onConflictDoUpdate({
        target: restaurants.id,
        set: {
          name: sql`excluded.name`,
          city: sql`excluded.city`,
          cuisine: sql`excluded.cuisine`,
          rating: sql`excluded.rating`,
          lat: sql`excluded.lat`,
          lng: sql`excluded.lng`,
          openHours: sql`excluded.open_hours`,
          isOpen: sql`excluded.is_open`,
          description: sql`excluded.description`,
        },
      });
  }

  // Upsert dishes in batches (price converted from INR to integer paise)
  const dishRows = rawDishes.map((d) => ({
    id: d.id,
    restaurantId: d.restaurant_id,
    name: d.name,
    price: Math.round(d.price * 100),
    veg: d.veg_type === 'veg',
    // Egg dishes only. A meat dish that also has egg stays off an eggetarian's menu.
    containsEgg: d.veg_type === 'egg',
    jainFriendly: d.jain_friendly,
    spiceLevel: d.spice_level,
    allergens: d.allergens,
    prepMinutes: d.prep_minutes,
  }));

  for (let i = 0; i < dishRows.length; i += 250) {
    const chunk = dishRows.slice(i, i + 250);
    await db
      .insert(dishes)
      .values(chunk)
      .onConflictDoUpdate({
        target: dishes.id,
        set: {
          restaurantId: sql`excluded.restaurant_id`,
          name: sql`excluded.name`,
          price: sql`excluded.price`,
          veg: sql`excluded.veg`,
          containsEgg: sql`excluded.contains_egg`,
          jainFriendly: sql`excluded.jain_friendly`,
          spiceLevel: sql`excluded.spice_level`,
          allergens: sql`excluded.allergens`,
          prepMinutes: sql`excluded.prep_minutes`,
        },
      });
  }

  const [rCountRow] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(restaurants);
  const [dCountRow] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(dishes);

  return { restaurants: rCountRow?.count ?? 0, dishes: dCountRow?.count ?? 0 };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  seedDatabase()
    .then(async (counts) => {
      console.log(`Seeded database: ${counts.restaurants} restaurants, ${counts.dishes} dishes.`);
      await pool.end();
    })
    .catch(async (err) => {
      console.error('Seed failed:', err);
      await pool.end();
      process.exit(1);
    });
}
