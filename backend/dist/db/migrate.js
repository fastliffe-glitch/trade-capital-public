import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
export const runMigrations = (db) => migrate(db, { migrationsFolder: fileURLToPath(new URL('../../migrations', import.meta.url)) });
