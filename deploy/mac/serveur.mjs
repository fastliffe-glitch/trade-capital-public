// Lance tout le site de TEST sur un ordinateur, sans Docker : base PostgreSQL, API, tâches de fond et adresse internet temporaire.
// Usage : node deploy/mac/serveur.mjs            adresse temporaire Cloudflare, qui change à chaque lancement
//         PUBLIC_URL=https://test.exemple.fr node deploy/mac/serveur.mjs      adresse déjà reliée au port 3000
// Tout ce qui est créé (base, secrets, e-mails, journaux) reste dans .serveur/, jamais envoyé sur GitHub.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const HOME = join(ROOT, '.serveur');
const BACKEND = join(ROOT, 'backend');
const PG = 'embedded-postgres@16.16.0-beta.19';
const PORT = Number(process.env.PORT ?? 3000);
const PG_PORT = Number(process.env.PG_PORT ?? 5439);
const say = (text) => console.log(`${new Date().toLocaleTimeString('fr-FR')}  ${text}`);
const need = (ok, text) => {
  if (!ok) throw new Error(text);
};
const npm = (args, cwd) => need(spawnSync('npm', [...args, '--no-audit', '--no-fund'], { cwd, stdio: ['ignore', 'inherit', 'inherit'] }).status === 0, `Échec : npm ${args.join(' ')}`);

const children = new Set();
let pg;
let stopping = false;
async function stop(code) {
  if (stopping) return;
  stopping = true;
  say('Arrêt en cours');
  const open = [...children];
  await Promise.all(open.map((c) => new Promise((done) => (c.exitCode !== null || c.signalCode ? done() : (c.once('exit', done), c.kill('SIGTERM'), setTimeout(() => c.kill('SIGKILL'), 15_000).unref())))));
  await pg?.stop();
  process.exit(code);
}

/** Lance un programme, garde son journal, et le relance s'il tombe. */
function keep(name, command, args, env, onText) {
  const log = createWriteStream(join(HOME, 'journaux', `${name}.log`), { flags: 'a', mode: 0o600 });
  let fails = 0;
  const go = () => {
    const started = Date.now();
    const child = spawn(command, args, { cwd: BACKEND, env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    children.add(child);
    for (const out of [child.stdout, child.stderr]) out.on('data', (d) => (log.write(d), onText?.(String(d))));
    child.on('error', (e) => log.write(`${e.message}\n`));
    child.on('close', () => {
      children.delete(child);
      if (stopping) return;
      fails = Date.now() - started > 60_000 ? 1 : fails + 1;
      if (fails > 5) return say(`${name} ne démarre pas. Voir .serveur/journaux/${name}.log`), void stop(1);
      say(`${name} s'est arrêté, nouvel essai`);
      setTimeout(go, fails * 2000);
    });
  };
  go();
}

async function database(secrets) {
  const tools = join(HOME, 'outils');
  if (!existsSync(join(tools, 'node_modules/embedded-postgres'))) {
    say('Installation de PostgreSQL dans le dossier du projet');
    mkdirSync(tools, { recursive: true });
    writeFileSync(join(tools, 'package.json'), '{"private":true}\n');
    npm(['install', '--save-exact', PG], tools);
  }
  const { default: EmbeddedPostgres } = await import(pathToFileURL(join(tools, 'node_modules/embedded-postgres/dist/index.js')).href);
  const log = createWriteStream(join(HOME, 'journaux/base.log'), { flags: 'a', mode: 0o600 });
  const dir = join(HOME, 'base');
  pg = new EmbeddedPostgres({ databaseDir: dir, port: PG_PORT, user: 'proprietaire', password: secrets.owner, authMethod: 'scram-sha-256', persistent: true, initdbFlags: ['--encoding=UTF8', '--locale=C'], postgresFlags: ['-c', 'listen_addresses=127.0.0.1', '-c', `unix_socket_directories=`], onLog: (m) => log.write(`${m}\n`), onError: (m) => log.write(`${m}\n`) });
  if (!existsSync(join(dir, 'PG_VERSION'))) await pg.initialise();
  await pg.start().catch(() => need(false, `PostgreSQL ne démarre pas. Voir .serveur/journaux/base.log`));

  const { Client } = createRequire(join(BACKEND, 'package.json'))('pg');
  const url = (user, password, name) => `postgres://${user}:${password}@127.0.0.1:${PG_PORT}/${name}`;
  const ask = async (name, queries) => {
    const c = new Client({ connectionString: url('proprietaire', secrets.owner, name) });
    await c.connect();
    try {
      for (const q of queries) await c.query(q);
    } finally {
      await c.end();
    }
  };
  const ready = join(HOME, 'base-prete');
  if (!existsSync(ready)) {
    // Même partage qu'en ligne : l'application lit et écrit des lignes, sans pouvoir changer la structure.
    await ask('postgres', ['drop database if exists trade_capital', 'drop role if exists trade_capital_app', 'create database trade_capital']);
    const all = 'alter default privileges in schema public grant';
    await ask('trade_capital', [
      `create role trade_capital_app login nosuperuser nocreatedb nocreaterole password '${secrets.app}'`,
      'grant connect on database trade_capital to trade_capital_app',
      'revoke all on schema public from public',
      'grant usage on schema public to trade_capital_app',
      `${all} select, insert, update, delete on tables to trade_capital_app`,
      `${all} usage, select on sequences to trade_capital_app`,
      `${all} execute on functions to trade_capital_app`,
    ]);
    writeFileSync(ready, `${new Date().toISOString()}\n`);
  }
  need(spawnSync(process.execPath, ['dist/cli/migrate.js'], { cwd: BACKEND, env: { ...process.env, ...base(secrets), DATABASE_URL: url('proprietaire', secrets.owner, 'trade_capital') }, stdio: ['ignore', 'ignore', 'inherit'] }).status === 0, 'La mise à jour de la base a échoué');
  return url('trade_capital_app', secrets.app, 'trade_capital');
}

/** Réglages de test : ventes et paiements factices, jamais d'argent réel. */
const base = (s) => ({ NODE_ENV: 'production', APP_ENV: 'staging', HOST: '127.0.0.1', PORT: String(PORT), TRUST_PROXY: '1', PUBLIC_URL: 'https://exemple.invalid', CORS_ORIGINS: 'https://exemple.invalid', SITE_DIR: join(ROOT, 'site'), APP_SECRETS: s.app_secrets, SIMULATOR_SEED: s.seed, MAIL_PROVIDER: 'file', MAIL_DIR: join(HOME, 'mails'), SALES_OPEN: 'true', CONTEST_OPEN: 'true', PAYMENT_PROVIDER: 'sandbox', STAFF_2FA_REQUIRED: 'true', LOG_LEVEL: 'info' });

/** Réglages propres à cette machine : une ligne NOM=valeur par réglage, comme SMTP_URL. */
function extra() {
  const file = join(HOME, 'reglages.env');
  if (!existsSync(file)) writeFileSync(file, '# Réglages de cette machine, jamais envoyés sur GitHub. Exemple :\n# MAIL_PROVIDER=smtp\n# SMTP_URL=\n# MAIL_FROM=\n', { mode: 0o600 });
  return Object.fromEntries(readFileSync(file, 'utf8').split('\n').map((l) => l.match(/^([A-Z_]+)=(.+)$/)).filter(Boolean).map((m) => [m[1], m[2].trim()]));
}

function secretsOf() {
  const file = join(HOME, 'secrets.json');
  const s = () => randomBytes(32).toString('hex');
  if (!existsSync(file)) writeFileSync(file, JSON.stringify({ owner: s(), app: s(), app_secrets: s(), seed: s() }), { mode: 0o600 });
  return JSON.parse(readFileSync(file, 'utf8'));
}

/** Tunnel gratuit et sans compte de Cloudflare, prévu pour des essais : l'adresse change à chaque lancement. */
const tunnel = () =>
  new Promise((done, fail) => {
    const own = join(HOME, 'bin/cloudflared');
    const command = existsSync(own) ? own : 'cloudflared';
    need(spawnSync(command, ['--version']).status === 0, 'cloudflared manque. Installez-le avec : brew install cloudflared');
    const late = setTimeout(() => fail(new Error('Pas d’adresse après 60 secondes. Voir .serveur/journaux/adresse.log')), 60_000);
    let first;
    keep('adresse', command, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${PORT}`], {}, (text) => {
      const found = text.match(/https:\/\/[a-z0-9]+(?:-[a-z0-9]+)+\.trycloudflare\.com/)?.[0];
      if (!found || found === first) return;
      // Le serveur connaît une seule adresse : si elle change en cours de route, tout doit repartir.
      if (first) return say('L’adresse a changé : relancez la commande'), void stop(1);
      first = found;
      clearTimeout(late);
      done(found);
    });
  });

async function main() {
  need(Number(process.versions.node.split('.')[0]) >= 22, 'Node.js 22 ou plus récent est nécessaire');
  process.umask(0o077);
  for (const d of ['journaux', 'mails', 'bin']) mkdirSync(join(HOME, d), { recursive: true, mode: 0o700 });
  if (!existsSync(join(BACKEND, 'node_modules/typescript'))) npm(['ci'], BACKEND);
  need(spawnSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.build.json'], { cwd: BACKEND, stdio: ['ignore', 'inherit', 'inherit'] }).status === 0, 'La construction du serveur a échoué');
  const secrets = secretsOf();
  const DATABASE_URL = await database(secrets);
  say('Base de données prête');
  const address = process.env.PUBLIC_URL ?? (await tunnel());
  const env = { ...base(secrets), ...extra(), DATABASE_URL, PUBLIC_URL: address, CORS_ORIGINS: address };
  need(env.APP_ENV === 'staging', 'Ce lanceur sert seulement au site de test');
  keep('site', process.execPath, ['dist/server.js'], env);
  keep('taches', process.execPath, ['dist/worker.js'], env);
  // Sur un Mac, empêche la mise en veille tant que le site tourne.
  if (process.platform === 'darwin') spawn('caffeinate', ['-i', '-s', '-w', String(process.pid)], { stdio: 'ignore' }).on('error', () => undefined);
  for (let i = 0; ; i++) {
    const ok = await fetch(`http://127.0.0.1:${PORT}/health/ready`).then((r) => r.ok, () => false);
    if (ok) break;
    need(i < 60, 'Le site ne répond pas. Voir .serveur/journaux/site.log');
    await new Promise((r) => setTimeout(r, 500));
  }
  writeFileSync(join(HOME, 'adresse.txt'), `${address}\n`);
  say(`Site de test ouvert : ${address}`);
  if (env.MAIL_PROVIDER === 'file') say('Aucun e-mail ne part : ils sont écrits dans .serveur/mails. Ajoutez SMTP_URL dans .serveur/reglages.env pour les envoyer.');
}

process.on('SIGINT', () => void stop(0));
process.on('SIGTERM', () => void stop(0));
main().catch((e) => (console.error(`Erreur : ${e.message}`), stop(1)));
