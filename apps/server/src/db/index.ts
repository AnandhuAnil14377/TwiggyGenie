import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { config } from '../config.js';
import * as schema from './schema.js';

export const pool = new Pool({
  connectionString: config.DATABASE_URL,
});

// Neon closes idle connections when it sleeps. Without a listener that error would stop the server;
// the pool has already dropped the connection and opens a new one for the next query.
pool.on('error', (err) => console.warn('[db] Idle connection closed:', err.message));

export const db = drizzle(pool, { schema });
export type Database = typeof db;
