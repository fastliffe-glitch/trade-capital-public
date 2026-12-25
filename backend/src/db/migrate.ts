import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type { Db } from './client.js';

export const runMigrations = (db: Db) => migrate(db, { migrationsFolder: fileURLToPath(new URL('../../migrations', import.meta.url)) });
