import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema.js';
export function connect(url, max = 10) {
    const pool = new pg.Pool({ connectionString: url, max, connectionTimeoutMillis: 5000, idleTimeoutMillis: 30000, statement_timeout: 15000 });
    // Une connexion inactive coupée par le serveur ne doit pas arrêter l'API.
    pool.on('error', (e) => console.error('Connexion PostgreSQL perdue :', e.message));
    return { db: drizzle(pool, { schema }), pool, close: () => pool.end() };
}
