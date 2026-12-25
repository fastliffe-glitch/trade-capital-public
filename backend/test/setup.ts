import { existsSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { readSiteConfig, syncCatalog } from '../src/catalog-sync.js';
import { connect } from '../src/db/client.js';
import { runMigrations } from '../src/db/migrate.js';
import { fileURLToPath } from 'node:url';

const siteConfig = fileURLToPath(new URL('../../site/config.js', import.meta.url));

/** Repart d'une base vide, avec les vraies migrations et le vrai catalogue du site. */
export default async function setup() {
  if (!process.env.TEST_DATABASE_URL && existsSync('.env')) process.loadEnvFile('.env');
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error('TEST_DATABASE_URL manque. Voir .env.example.');
  if (!new URL(url).pathname.endsWith('_test')) throw new Error('Le nom de la base de test doit finir par _test : elle est vidée à chaque lancement.');
  const { db, close } = connect(url, 2);
  try {
    await db.execute(sql`drop schema if exists drizzle cascade`);
    await db.execute(sql`drop schema public cascade`);
    await db.execute(sql`create schema public`);
    await runMigrations(db);
    await syncCatalog(db, readSiteConfig(siteConfig));
  } finally {
    await close();
  }
}
