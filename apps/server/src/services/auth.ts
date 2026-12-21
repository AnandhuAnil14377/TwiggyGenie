import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { and, eq, gt } from 'drizzle-orm';
import { config } from '../config.js';
import { db } from '../db/index.js';
import { apiTokens, users, type DietType } from '../db/schema.js';
import { TwiggyError } from './errors.js';

export const CITY_COORDS: Record<string, { lat: number; lng: number; defaultAddress: string }> = {
  bengaluru: { lat: 12.9716, lng: 77.5946, defaultAddress: '100 Feet Road, Indiranagar, Bengaluru' },
  bangalore: { lat: 12.9716, lng: 77.5946, defaultAddress: '100 Feet Road, Indiranagar, Bengaluru' },
  mumbai: { lat: 19.076, lng: 72.8777, defaultAddress: 'Linking Road, Bandra West, Mumbai' },
  delhi: { lat: 28.6139, lng: 77.209, defaultAddress: 'Connaught Place, New Delhi' },
  hyderabad: { lat: 17.385, lng: 78.4867, defaultAddress: 'Road No. 12, Banjara Hills, Hyderabad' },
  chennai: { lat: 13.0827, lng: 80.2707, defaultAddress: 'Usman Road, T. Nagar, Chennai' },
  pune: { lat: 18.5204, lng: 73.8567, defaultAddress: 'Lane 7, Koregaon Park, Pune' },
};

export function resolveCityInfo(cityInput: string): {
  city: string;
  lat: number;
  lng: number;
  defaultAddress: string;
} {
  const key = cityInput.trim().toLowerCase();
  const canonicalNames: Record<string, string> = {
    bengaluru: 'Bengaluru',
    bangalore: 'Bengaluru',
    mumbai: 'Mumbai',
    delhi: 'Delhi',
    hyderabad: 'Hyderabad',
    chennai: 'Chennai',
    pune: 'Pune',
  };
  const info = CITY_COORDS[key];
  if (info && canonicalNames[key]) {
    return { city: canonicalNames[key], ...info };
  }
  return {
    city: 'Bengaluru',
    ...CITY_COORDS.bengaluru!,
  };
}

export function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export interface SafeUserProfile {
  id: string;
  email: string;
  name: string;
  diet: DietType;
  allergens: string[];
  defaultBudgetInr: number;
  defaultBudgetPaise: number;
  city: string;
  address: string;
  lat: number;
  lng: number;
}

export function toSafeUserProfile(row: typeof users.$inferSelect): SafeUserProfile {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    diet: row.diet,
    allergens: row.allergens,
    defaultBudgetInr: Math.round(row.defaultBudget / 100),
    defaultBudgetPaise: row.defaultBudget,
    city: row.city,
    address: row.address,
    lat: row.lat,
    lng: row.lng,
  };
}

export function signSessionJwt(userId: string): string {
  return jwt.sign({ sub: userId }, config.JWT_SECRET, { expiresIn: '7d' });
}

export function verifySessionJwt(token: string): string | null {
  try {
    const decoded = jwt.verify(token, config.JWT_SECRET) as { sub?: string };
    return typeof decoded.sub === 'string' ? decoded.sub : null;
  } catch {
    return null;
  }
}

export async function mintApiTokenForUser(userId: string, ttlHours = 24 * 7): Promise<string> {
  const rawToken = `tg_${crypto.randomBytes(24).toString('hex')}`;
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + ttlHours * 60 * 60 * 1000);
  await db.insert(apiTokens).values({
    tokenHash,
    userId,
    expiresAt,
  });
  return rawToken;
}

export async function signupUser(input: {
  email: string;
  password: string;
  name?: string;
  diet?: DietType;
  allergens?: string[];
  budgetInr?: number;
  city?: string;
  address?: string;
}): Promise<{ user: SafeUserProfile; sessionJwt: string; bearerToken: string }> {
  const email = input.email.trim().toLowerCase();
  const existing = await db.select().from(users).where(eq(users.email, email)).limit(1);
  if (existing.length > 0) {
    throw new TwiggyError('VALIDATION_ERROR', 'An account with this email already exists.', 409);
  }

  const passwordHash = await bcrypt.hash(input.password, 10);
  const cityInfo = resolveCityInfo(input.city ?? 'Bengaluru');
  const budgetPaise = Math.round((input.budgetInr ?? 500) * 100);

  const [created] = await db
    .insert(users)
    .values({
      email,
      passwordHash,
      name: input.name?.trim() || 'Diner',
      diet: input.diet ?? 'veg',
      allergens: (input.allergens ?? []).map((a) => a.trim().toLowerCase()).filter(Boolean),
      defaultBudget: budgetPaise,
      city: cityInfo.city,
      address: input.address?.trim() || cityInfo.defaultAddress,
      lat: cityInfo.lat,
      lng: cityInfo.lng,
    })
    .returning();

  if (!created) {
    throw new TwiggyError('VALIDATION_ERROR', 'Could not create user.', 500);
  }

  const sessionJwt = signSessionJwt(created.id);
  const bearerToken = await mintApiTokenForUser(created.id);
  return { user: toSafeUserProfile(created), sessionJwt, bearerToken };
}

export async function loginUser(input: {
  email: string;
  password: string;
}): Promise<{ user: SafeUserProfile; sessionJwt: string; bearerToken: string }> {
  const email = input.email.trim().toLowerCase();
  const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
  if (!user) {
    throw new TwiggyError('UNAUTHORIZED', 'Invalid email or password.', 401);
  }
  const ok = await bcrypt.compare(input.password, user.passwordHash);
  if (!ok) {
    throw new TwiggyError('UNAUTHORIZED', 'Invalid email or password.', 401);
  }
  const sessionJwt = signSessionJwt(user.id);
  const bearerToken = await mintApiTokenForUser(user.id);
  return { user: toSafeUserProfile(user), sessionJwt, bearerToken };
}

export async function createEvalUserAndToken(input: {
  diet: DietType;
  allergens: string[];
  city: string;
  budget: number;
  address?: string;
}): Promise<{ token: string; user: SafeUserProfile }> {
  const randomSuffix = crypto.randomBytes(8).toString('hex');
  const email = `eval_${randomSuffix}@eval.twiggy.local`;
  const passwordHash = await bcrypt.hash(crypto.randomBytes(16).toString('hex'), 6);
  const cityInfo = resolveCityInfo(input.city);
  const budgetPaise = Math.round(input.budget * 100);

  const [created] = await db
    .insert(users)
    .values({
      email,
      passwordHash,
      name: `Eval User (${input.diet})`,
      diet: input.diet,
      allergens: input.allergens.map((a) => a.trim().toLowerCase()).filter(Boolean),
      defaultBudget: budgetPaise,
      city: cityInfo.city,
      address: input.address?.trim() || cityInfo.defaultAddress,
      lat: cityInfo.lat,
      lng: cityInfo.lng,
    })
    .returning();

  if (!created) {
    throw new TwiggyError('VALIDATION_ERROR', 'Failed to create eval user.', 500);
  }

  const token = await mintApiTokenForUser(created.id, 24);
  return { token, user: toSafeUserProfile(created) };
}

export async function verifyBearerToken(
  rawToken: string
): Promise<{ user: SafeUserProfile; rawToken: string; expiresAt: Date } | null> {
  if (!rawToken) return null;
  const tokenHash = hashToken(rawToken);
  const now = new Date();
  const rows = await db
    .select({
      user: users,
      expiresAt: apiTokens.expiresAt,
    })
    .from(apiTokens)
    .innerJoin(users, eq(apiTokens.userId, users.id))
    .where(and(eq(apiTokens.tokenHash, tokenHash), gt(apiTokens.expiresAt, now)))
    .limit(1);

  const match = rows[0];
  if (!match) return null;
  return {
    user: toSafeUserProfile(match.user),
    rawToken,
    expiresAt: match.expiresAt,
  };
}

export async function getUserProfile(userId: string): Promise<SafeUserProfile> {
  const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user) {
    throw new TwiggyError('NOT_FOUND', 'User not found.', 404);
  }
  return toSafeUserProfile(user);
}

export async function updateUserProfile(
  userId: string,
  patch: {
    name?: string;
    diet?: DietType;
    allergens?: string[];
    defaultBudgetInr?: number;
    city?: string;
    address?: string;
  }
): Promise<SafeUserProfile> {
  const existing = await getUserProfile(userId);
  const updates: Partial<typeof users.$inferInsert> = {};

  if (patch.name !== undefined) updates.name = patch.name.trim();
  if (patch.diet !== undefined) updates.diet = patch.diet;
  if (patch.allergens !== undefined) {
    updates.allergens = patch.allergens.map((a) => a.trim().toLowerCase()).filter(Boolean);
  }
  if (patch.defaultBudgetInr !== undefined) {
    updates.defaultBudget = Math.round(patch.defaultBudgetInr * 100);
  }
  if (patch.city !== undefined && patch.city.toLowerCase() !== existing.city.toLowerCase()) {
    const cityInfo = resolveCityInfo(patch.city);
    updates.city = cityInfo.city;
    updates.lat = cityInfo.lat;
    updates.lng = cityInfo.lng;
    if (patch.address === undefined) {
      updates.address = cityInfo.defaultAddress;
    }
  }
  if (patch.address !== undefined) {
    updates.address = patch.address.trim();
  }

  const [updated] = await db
    .update(users)
    .set(updates)
    .where(eq(users.id, userId))
    .returning();

  if (!updated) {
    throw new TwiggyError('NOT_FOUND', 'User not found.', 404);
  }
  return toSafeUserProfile(updated);
}
