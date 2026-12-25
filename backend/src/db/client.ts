import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema.js';

export type Db = NodePgDatabase<typeof schema>;
/** Base ou transaction en cours : les services acceptent les deux. */
export type Executor = Db | Parameters<Parameters<Db['transaction']>[0]>[0];

export function connect(url: string, max = 10) {
  const pool = new pg.Pool({ connectionString: url, max, connectionTimeoutMillis: 5000, idleTimeoutMillis: 30000, statement_timeout: 15000 });
  // Une connexion inactive coupée par le serveur ne doit pas arrêter l'API.
  pool.on('error', (e) => console.error('Connexion PostgreSQL perdue :', e.message));
  return { db: drizzle(pool, { schema }), pool, close: () => pool.end() };
}
