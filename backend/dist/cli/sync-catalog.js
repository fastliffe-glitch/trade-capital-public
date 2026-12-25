import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readSiteConfig, syncCatalog } from '../catalog-sync.js';
import { run } from './run.js';
const path = process.argv[2] ? resolve(process.argv[2]) : fileURLToPath(new URL('../../../site/config.js', import.meta.url));
await run(async (db) => {
    const r = await syncCatalog(db, readSiteConfig(path));
    return `${r.formulas} formules et ${r.offers} offres, ${r.changes} changement(s).`;
});
