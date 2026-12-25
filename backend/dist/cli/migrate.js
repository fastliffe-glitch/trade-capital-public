import { runMigrations } from '../db/migrate.js';
import { run } from './run.js';
await run(async (db) => {
    await runMigrations(db);
    return 'Migrations appliquées.';
});
