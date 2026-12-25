import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { close, db, makeConfig, signUp } from './helpers.js';

// Vrai aller-retour avec pg_dump et pg_restore : ils doivent être installés, en version 16 ou plus.
const run = promisify(execFile);
const URL_DB = process.env['TEST_DATABASE_URL']!;
const target = URL_DB.replace(/\/[^/]+$/, '/retour_test');
const BACKUP_SECRET = randomBytes(32).toString('hex');
let dir: string;
const cli = (args: string[], over: Record<string, string> = {}) =>
  run('npx', ['tsx', 'src/cli/backup.ts', ...args], { env: { ...process.env, NODE_ENV: 'test', DATABASE_URL: URL_DB, CORS_ORIGINS: 'http://localhost:8000', APP_SECRETS: 'secret-de-test-secret-de-test-secret', SIMULATOR_SEED: 'graine-de-test-graine', BACKUP_DIR: dir, BACKUP_SECRET, ...over } }).then((r) => ({ code: 0, out: r.stdout }), (e: { code: number; stderr: string }) => ({ code: e.code, out: e.stderr }));

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'tc-sauvegarde-'));
  await db.execute(sql`drop database if exists retour_test`);
  await db.execute(sql`create database retour_test`);
});
afterAll(async () => {
  await db.execute(sql`drop database if exists retour_test with (force)`);
  await rm(dir, { recursive: true });
  await close();
});

describe('sauvegarde et restauration', () => {
  it('chiffre, contrôle, restaure dans une base vide et refuse un fichier modifié', async () => {
    const app = await buildApp(makeConfig(), db);
    const u = await signUp(app);
    await app.close();
    const made = await cli(['une']);
    expect(made).toMatchObject({ code: 0 });
    expect(made.out).toContain('restaurée pour contrôle');
    const [name] = await readdir(dir);
    const file = join(dir, name!);
    const bytes = await readFile(file);
    expect(bytes.includes(u.email)).toBe(false);
    expect(bytes.includes('PGDMP')).toBe(false);
    const { rows } = await db.execute<{ ok: boolean }>(sql`select last_ok_at > now() - interval '1 minute' as ok from job_runs where job = 'sauvegarde'`);
    expect(rows[0]!.ok).toBe(true);
    // Aucune base de contrôle ne reste sur le serveur.
    expect((await db.execute(sql`select 1 from pg_database where datname like 'controle\_%'`)).rows).toHaveLength(0);

    const wrong = await cli(['restaurer', file, target], { BACKUP_SECRET: 'x'.repeat(32) });
    expect(wrong.code).not.toBe(0);
    expect(wrong.out).toContain('mauvais BACKUP_SECRET');
    bytes[bytes.length >> 1]! ^= 1;
    await writeFile(`${file}.modifie`, bytes);
    expect((await cli(['restaurer', `${file}.modifie`, target])).out).toContain('modifiée');

    expect(await cli(['restaurer', file, target])).toMatchObject({ code: 0 });
    const found = await run('psql', [target, '-Atc', `select count(*) from users where email = '${u.email}'`]);
    expect(found.stdout.trim()).toBe('1');
    // Une base déjà remplie n'est jamais écrasée.
    expect((await cli(['restaurer', file, target])).out).toContain('doit être vide');
  }, 60_000);
});
