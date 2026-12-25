import { readdirSync, readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { connect } from '../src/db/client.js';
import { call, close, makeApp, makeConfig, newEmail, newIp, ORIGIN, PASSWORD, signUp } from './helpers.js';

let app: FastifyInstance;
beforeAll(async () => void (app = await makeApp()));
afterAll(async () => (await app.close(), await close()));

/** La plus petite configuration acceptée en production. */
const PROD = { NODE_ENV: 'production', CORS_ORIGINS: 'https://exemple.fr', PUBLIC_URL: 'https://exemple.fr', MAIL_PROVIDER: 'smtp', SMTP_URL: 'smtp://127.0.0.1:1', SELLER_NAME: 'Exemple', SELLER_ADDRESS: '1 rue Exemple, Paris', CONTACT_EMAIL: 'contact@exemple.fr', CONTACT_PHONE: '0100000000', HOST_DETAILS: 'Hébergeur Exemple', MAIL_SERVICE: 'Service Exemple' };

describe('protections HTTP', () => {
  it('n’autorise en CORS que les origines configurées', async () => {
    const ok = await call(app, '/v1/catalog');
    expect([ok.headers['access-control-allow-origin'], ok.headers['access-control-allow-credentials']]).toEqual([ORIGIN, 'true']);
    expect((await call(app, '/v1/catalog', { origin: 'https://pirate.exemple' })).headers['access-control-allow-origin']).toBeUndefined();
    const pre = await call(app, '/v1/accounts', { method: 'OPTIONS', headers: { 'access-control-request-method': 'POST' } });
    expect([pre.status, pre.headers['access-control-allow-origin']]).toEqual([204, ORIGIN]);
  });

  it('bloque les demandes venues d’un autre site', async () => {
    const u = await signUp(app);
    const send = (origin: string | null) => call(app, '/v1/accounts', { cookie: u.cookie, origin, body: { formula: 'deux', size: 10000 } });
    expect((await send('https://pirate.exemple')).json.error.code).toBe('origine_refusee');
    expect((await send('null')).status).toBe(403);
    expect((await send(null)).status).toBe(403);
    expect((await send(ORIGIN)).status).toBe(201);
  });

  it('envoie les en-têtes de sécurité et interdit le cache', async () => {
    const { headers } = await call(app, '/v1/catalog');
    expect(headers['content-security-policy']).toContain("default-src 'none'");
    expect([headers['x-content-type-options'], headers['cache-control']]).toEqual(['nosniff', 'no-store']);
    expect(headers['x-powered-by']).toBeUndefined();
  });

  it('limite le nombre de demandes par adresse IP', async () => {
    const small = await makeApp({ RATE_LIMIT_PER_MINUTE: '3' });
    const ip = newIp();
    const seen: number[] = [];
    for (let i = 0; i < 4; i++) seen.push((await call(small, '/v1/catalog', { ip })).status);
    expect(seen).toEqual([200, 200, 200, 429]);
    expect((await call(small, '/v1/catalog')).status).toBe(200);
    await small.close();
  });

  it('ne croit pas une fausse adresse IP quand aucun proxy n’est déclaré', async () => {
    const direct = await makeApp({ RATE_LIMIT_PER_MINUTE: '2', TRUST_PROXY: '0' });
    const seen: number[] = [];
    for (let i = 0; i < 3; i++) seen.push((await call(direct, '/v1/catalog')).status);
    expect(seen).toEqual([200, 200, 429]);
    await direct.close();
  });

  it('refuse un corps trop gros, un JSON cassé et une adresse inconnue, sans détail technique', async () => {
    const big = await call(app, '/v1/auth/login', { body: { email: newEmail(), password: 'x'.repeat(40_000) } });
    const broken = await call(app, '/v1/auth/login', { method: 'POST', body: '{"email":', headers: { 'content-type': 'application/json' } });
    expect([big.status, broken.status, (await call(app, '/v1/rien')).status]).toEqual([413, 400, 404]);
    expect(broken.raw).not.toMatch(/SyntaxError|at |node_modules/);
  });

  it('utilise un cookie __Host- sécurisé en production', async () => {
    const prod = await makeApp({ ...PROD });
    const r = await call(prod, '/v1/auth/register', { origin: 'https://exemple.fr', body: { email: newEmail(), password: PASSWORD, displayName: 'Test', ageConfirmed: true } });
    expect(r.setCookie).toMatchObject({ name: '__Host-tc_session', secure: true, httpOnly: true, sameSite: 'Lax', path: '/' });
    expect(r.setCookie!.domain).toBeUndefined();
    expect(r.headers['strict-transport-security']).toContain('max-age=');
    await prod.close();
  });
});

describe('pannes et configuration', () => {
  it('signale une base arrêtée sans montrer l’erreur', async () => {
    const down = connect('postgres://u:secret-de-test@127.0.0.1:1/rien_test', 1);
    const broken = await buildApp(makeConfig(), down.db);
    const [live, ready, login] = [await call(broken, '/health/live'), await call(broken, '/health/ready'), await call(broken, '/v1/catalog')];
    expect([live.status, ready.status, login.status]).toEqual([200, 503, 500]);
    expect(login.json.error).toMatchObject({ code: 'erreur_interne', message: 'Une erreur est survenue.' });
    expect(ready.raw + login.raw).not.toMatch(/ECONNREFUSED|secret|select/i);
    await broken.close();
    await down.close();
  });

  it('refuse une configuration dangereuse, sans afficher les valeurs', () => {
    const base = { ...PROD, DATABASE_URL: 'postgres://u:tres-secret@h/db', APP_SECRETS: 'x'.repeat(32), SIMULATOR_SEED: 'y'.repeat(32) };
    expect(loadConfig(base).PORT).toBe(3000);
    expect(() => loadConfig({ ...base, CORS_ORIGINS: '*' })).toThrow('CORS_ORIGINS');
    expect(() => loadConfig({ ...base, NODE_ENV: 'production', CORS_ORIGINS: 'http://exemple.fr' })).toThrow('https');
    expect(() => loadConfig({ ...base, NODE_ENV: 'production', DATABASE_URL: 'postgres://u:changer_ce_mot_de_passe@h/db' })).toThrow('exemple');
    // Verrous commerciaux : aucune vente, aucun paiement et aucun concours en production.
    for (const [key, value] of Object.entries({ SALES_OPEN: 'true', PAYMENT_PROVIDER: 'sandbox', CONTEST_OPEN: 'true', STAFF_2FA_REQUIRED: 'false', MAIL_PROVIDER: 'none', APP_SECRETS: 'court', SELLER_NAME: '', CONTACT_EMAIL: '', HOST_DETAILS: '' })) expect(() => loadConfig({ ...base, [key]: value }), key).toThrow(key);
    expect(() => loadConfig({ ...base, APP_ENV: 'staging', PAYMENT_PROVIDER: 'stripe', STRIPE_SECRET_KEY: 'sk_live_x', STRIPE_WEBHOOK_SECRET: 'whsec_x' })).toThrow('clé de test');
    // Un site de test peut garder ses e-mails dans un dossier, mais pas s'en passer.
    const essai = { ...base, APP_ENV: 'staging', SMTP_URL: '' };
    expect(loadConfig({ ...essai, MAIL_PROVIDER: 'file' }).MAIL_PROVIDER).toBe('file');
    expect(() => loadConfig({ ...essai, MAIL_PROVIDER: 'none' })).toThrow('MAIL_PROVIDER');
    try {
      loadConfig({ ...base, PORT: 'x' });
      expect.unreachable();
    } catch (e) {
      expect(String(e)).not.toContain('tres-secret');
    }
  });

  it('décrit toutes les variables dans .env.example', () => {
    const example = readFileSync(new URL('../.env.example', import.meta.url), 'utf8');
    for (const key of Object.keys(makeConfig())) expect(example, key).toMatch(new RegExp(`^${key}=`, 'm'));
  });

  it('ne laisse aucun secret dans le site public', () => {
    const dir = new URL('../../site/', import.meta.url);
    for (const f of readdirSync(dir)) if (/\.(js|html|css)$/.test(f)) expect(readFileSync(new URL(f, dir), 'utf8'), f).not.toMatch(/postgres:\/\/|DATABASE_URL|sk_live|sk-ant-|BEGIN [A-Z ]*PRIVATE KEY|ghp_/);
  });
});
