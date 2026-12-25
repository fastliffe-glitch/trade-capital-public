import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import { mkdir, open, readdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';
import { loadConfig } from '../config.js';
import { createContext } from '../context.js';
import { connect } from '../db/client.js';
import { runJob } from '../jobs/index.js';
import { check, open as unlock, seal } from './sealed-file.js';

// Sauvegardes chiffrées de PostgreSQL. Les outils pg_dump et pg_restore doivent être installés.
//   backup.js une                 une sauvegarde, puis sa restauration de contrôle
//   backup.js boucle              la même chose toutes les 24 heures
//   backup.js restaurer FICHIER   dans la base de DATABASE_URL, qui doit être vide. Une autre base peut être donnée après le fichier

const env = process.env;
const url = env['DATABASE_URL'] ?? '';
const dir = env['BACKUP_DIR'] || '.sauvegardes';
const keepDays = Number(env['BACKUP_KEEP_DAYS'] || 30);
const secret = env['BACKUP_SECRET'] ?? '';
const DAY = 86_400_000;
const NAME = /^trade-capital-.*\.dump\.chiffre$/;

/** Lance un outil PostgreSQL. L'adresse de la base passe par l'environnement : elle n'apparaît pas dans la liste des processus. */
async function tool(name: string, args: string[], db: string, io: { input?: (to: Writable) => Promise<void>; output?: (from: Readable) => Promise<void> }) {
  const u = new URL(db);
  const child = spawn(name, args, {
    env: { ...env, PGHOST: u.hostname, PGPORT: u.port || '5432', PGUSER: decodeURIComponent(u.username), PGPASSWORD: decodeURIComponent(u.password), PGDATABASE: u.pathname.slice(1), PGSSLMODE: u.searchParams.get('sslmode') ?? 'prefer' },
    stdio: [io.input ? 'pipe' : 'ignore', io.output ? 'pipe' : 'ignore', 'pipe'],
  });
  let errors = '';
  child.stderr!.on('data', (d: Buffer) => (errors = (errors + d.toString()).slice(-2000)));
  const ended = once(child, 'close') as Promise<[number]>;
  const [flow, [code]] = await Promise.all([Promise.allSettled([io.input?.(child.stdin!), io.output?.(child.stdout!)]), ended]);
  if (code !== 0) throw new Error(`${name} a échoué : ${errors.trim().split('\n').at(-1)}`);
  for (const f of flow) if (f.status === 'rejected') throw f.reason;
}

const at = (db: string, name: string) => Object.assign(new URL(db), { pathname: `/${name}` }).toString();

async function query<T extends pg.QueryResultRow>(db: string, text: string) {
  const c = new pg.Client({ connectionString: db });
  await c.connect();
  try {
    return (await c.query<T>(text)).rows;
  } finally {
    await c.end();
  }
}
/** Le nombre de lignes de chaque table : ce qui est comparé après une restauration. */
async function counts(db: string) {
  const tables = await query<{ t: string }>(db, "select format('%I.%I', schemaname, tablename) as t from pg_tables where schemaname in ('public', 'drizzle') order by 1");
  if (!tables.length) return {};
  const rows = await query<{ t: string; n: string }>(db, tables.map(({ t }) => `select '${t.replaceAll("'", "''")}' as t, count(*)::text as n from ${t}`).join(' union all '));
  return Object.fromEntries(rows.map((r) => [r.t, Number(r.n)]));
}

export async function restore(file: string, target: string) {
  // Le fichier est vérifié en entier avant d'écrire la première ligne dans la base.
  await check(file, secret);
  await tool('pg_restore', ['--no-owner', '--exit-on-error', '--single-transaction', '--dbname', new URL(target).pathname.slice(1)], target, { input: (to) => pipeline(unlock(file, secret), to) });
}

async function backup() {
  if (secret.length < 32) throw new Error('BACKUP_SECRET doit avoir 32 caractères au moins');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `trade-capital-${new Date().toISOString().replace(/[:.]/g, '-')}.dump.chiffre`);
  const before = await counts(url);
  await tool('pg_dump', ['--format=custom', '--compress=6'], url, { output: (from) => pipeline(from, seal(secret), createWriteStream(`${file}.partiel`, { mode: 0o600 })) });
  const handle = await open(`${file}.partiel`, 'r+');
  await handle.sync();
  await handle.close();
  await rename(`${file}.partiel`, file);

  // Une sauvegarde jamais restaurée ne vaut rien : elle est relue dans une base temporaire, puis comparée.
  const temporary = `controle_${Date.now()}`;
  await query(url, `create database ${temporary}`);
  try {
    await restore(file, at(url, temporary));
    const [after, now] = [await counts(at(url, temporary)), await counts(url)];
    // La base vit pendant la copie : chaque table doit tomber entre l'état d'avant et l'état d'après.
    for (const [t, n] of Object.entries(before)) {
      const [low, high] = [Math.min(n, now[t] ?? 0), Math.max(n, now[t] ?? 0)];
      if (after[t] === undefined || after[t] < low || after[t] > high) throw new Error(`Restauration de contrôle : la table ${t} ne correspond pas (${after[t]} au lieu de ${low} à ${high})`);
    }
  } finally {
    await query(url, `drop database if exists ${temporary} with (force)`);
  }

  // Le ménage ne passe qu'après une sauvegarde réussie, et garde toujours les 3 dernières.
  const old = (await readdir(dir)).filter((f) => NAME.test(f)).sort().slice(0, -3);
  for (const f of old) if ((await stat(join(dir, f))).mtimeMs < Date.now() - keepDays * DAY) await rm(join(dir, f));
  for (const f of await readdir(dir)) if (f.endsWith('.partiel')) await rm(join(dir, f));
  const { size } = await stat(file);
  console.log(JSON.stringify({ service: 'backup', msg: 'Sauvegarde faite et restaurée pour contrôle', file, octets: size, tables: Object.keys(before).length }));
}

/** Le résultat est noté comme les autres tâches : l'administration le voit, et le worker alerte si rien ne réussit en 26 heures. */
async function recorded() {
  const { db, close } = connect(url, 1);
  try {
    // Première mise en ligne : la base est encore vide, il n'y a pas de table pour noter le résultat.
    const ready = (await query<{ ok: boolean }>(url, "select to_regclass('public.job_runs') is not null as ok"))[0]!.ok;
    if (!ready) return await backup();
    const error = await runJob(createContext(loadConfig(), db), { name: 'sauvegarde', everySeconds: 86_400, run: backup });
    if (error) throw error;
  } finally {
    await close();
  }
}

const [command, file, target = url] = process.argv.slice(2);
if (command === 'une') await recorded();
else if (command === 'boucle') {
  process.on('SIGTERM', () => process.exit(0));
  for (;;) {
    const ok = await recorded().then(() => true, (e: unknown) => (console.error(JSON.stringify({ service: 'backup', msg: 'Sauvegarde ratée', err: e instanceof Error ? e.message : String(e) })), false));
    await sleep(ok ? DAY : 15 * 60_000);
  }
} else if (command === 'restaurer' && file) {
  if (Object.keys(await counts(target)).length) throw new Error('La base de destination doit être vide');
  await restore(file, target);
  console.log('Restauration terminée.', JSON.stringify(await counts(target)));
} else {
  console.error('Usage : backup.js une | boucle | restaurer FICHIER [URL_BASE_VIDE]');
  process.exitCode = 1;
}
