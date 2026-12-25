import { readFileSync } from 'node:fs';
import { and, desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { docs } from '../src/docs.js';
import { emails, pageViews, users } from '../src/db/schema.js';
import { listNames } from '../src/services/lists.js';
import { totpCode, totpStep } from '../src/security/totp.js';
import { buy, call, close, db, makeApp, makeShop, newEmail, newIp, ORIGIN, PASSWORD, signUp, type Shop } from './helpers.js';

let s: Shop;
let admin: Awaited<ReturnType<typeof signUp>>, support: typeof admin;
beforeAll(async () => {
  s = await makeShop({ SITE_DIR: '../site' });
  [admin, support] = [await signUp(s.app, 'admin'), await signUp(s.app, 'support')];
});
afterAll(async () => (await s.app.close(), await close()));
const post = (url: string, cookie: string | undefined, body?: object) => call(s.app, url, { method: 'POST', cookie, ...(body && { body }) });

/** Lit le lien secret dans le dernier e-mail, comme le ferait le client. */
async function tokenFor(email: string, template: string) {
  const [m] = await db.select().from(emails).where(and(eq(emails.recipient, email), eq(emails.template, template))).orderBy(desc(emails.createdAt)).limit(1);
  return m!.body!.text.match(/#\/[a-z-]+\/([\w-]{43})/)![1]!;
}

describe('adresse et mot de passe', () => {
  it('vérifie l’adresse avec un lien qui sert une seule fois', async () => {
    const email = newEmail();
    const r = await call(s.app, '/v1/auth/register', { body: { email, password: PASSWORD, displayName: 'Camille', ageConfirmed: true, country: 'FR' } });
    const me = async () => (await call(s.app, '/v1/profile', { cookie: r.cookie })).json.profile;
    expect(await me()).toMatchObject({ emailVerified: false, country: 'FR' });
    const token = await tokenFor(email, 'verify_email');
    expect((await post('/v1/auth/verify-email', undefined, { token: 'A'.repeat(43) })).status).toBe(400);
    expect((await post('/v1/auth/verify-email', undefined, { token })).status).toBe(204);
    expect((await me()).emailVerified).toBe(true);
    expect((await post('/v1/auth/verify-email', undefined, { token })).status).toBe(400);
  });

  it('change un mot de passe oublié, ferme les sessions et ne révèle pas qui est inscrit', async () => {
    const u = await signUp(s.app);
    const [known, unknown] = [await post('/v1/auth/password/forgot', undefined, { email: u.email }), await post('/v1/auth/password/forgot', undefined, { email: newEmail() })];
    expect([known.status, known.raw]).toEqual([unknown.status, unknown.raw]);
    const token = await tokenFor(u.email, 'reset_password');
    expect((await post('/v1/auth/password/reset', undefined, { token, password: 'court' })).status).toBe(400);
    expect((await post('/v1/auth/password/reset', undefined, { token, password: 'nouvelle-phrase-7h3k' })).status).toBe(204);
    expect((await call(s.app, '/v1/auth/me', { cookie: u.cookie })).status).toBe(401);
    expect((await post('/v1/auth/password/reset', undefined, { token, password: 'encore-une-phrase-7h3k' })).status).toBe(400);
    expect((await call(s.app, '/v1/auth/login', { body: { email: u.email, password: PASSWORD } })).status).toBe(401);
    expect((await call(s.app, '/v1/auth/login', { body: { email: u.email, password: 'nouvelle-phrase-7h3k' } })).status).toBe(200);
  });

  it('active la double authentification, puis l’exige à la connexion', async () => {
    const u = await signUp(s.app);
    const { secret } = (await post('/v1/auth/2fa/setup', u.cookie)).json;
    const codeAt = (shift: number) => totpCode(secret, totpStep() + shift);
    expect((await post('/v1/auth/2fa/enable', u.cookie, { code: '000000' })).status).toBe(400);
    expect((await post('/v1/auth/2fa/enable', u.cookie, { code: codeAt(0) })).json.backupCodes).toHaveLength(10);
    const login = (code?: string) => call(s.app, '/v1/auth/login', { body: { email: u.email, password: PASSWORD, ...(code && { code }) } });
    expect((await login()).json.error.code).toBe('code_requis');
    expect((await login(codeAt(0))).status).toBe(401);
    expect((await login(codeAt(1))).status).toBe(200);
    const [row] = await db.select().from(users).where(eq(users.id, u.id));
    expect(row!.totpSecret).not.toContain(secret);
  });

  it('exige la double authentification pour l’équipe quand elle est obligatoire', async () => {
    const strict = await makeApp({ STAFF_2FA_REQUIRED: 'true' });
    expect((await call(strict, '/v1/admin/stats', { cookie: admin.cookie })).json.error.code).toBe('double_authentification_requise');
    await strict.close();
  });
});

describe('support et notifications', () => {
  it('relie le client et l’équipe, sans montrer les messages des autres', async () => {
    const [u, other] = [await signUp(s.app), await signUp(s.app)];
    const { id } = (await post('/v1/tickets', u.cookie, { subject: 'Une question', message: 'Bonjour, <b>aide</b>' })).json;
    expect((await call(s.app, `/v1/tickets/${id}`, { cookie: other.cookie })).status).toBe(404);
    expect((await post(`/v1/tickets/${id}/messages`, other.cookie, { message: 'intrus' })).status).toBe(404);
    expect((await call(s.app, `/v1/admin/tickets/${id}`, { cookie: u.cookie })).status).toBe(403);
    expect((await post(`/v1/admin/tickets/${id}/messages`, support.cookie, { message: 'Voici la réponse.' })).status).toBe(201);
    const t = (await call(s.app, `/v1/tickets/${id}`, { cookie: u.cookie })).json;
    expect([t.ticket.status, t.messages.map((m: { fromStaff: boolean }) => m.fromStaff)]).toEqual(['answered', [false, true]]);
    const n = (await call(s.app, '/v1/notifications', { cookie: u.cookie })).json;
    expect(n).toMatchObject({ unread: 1, notifications: [{ title: 'Réponse du support', link: `#/support/${id}` }] });
    await post('/v1/notifications/read', u.cookie);
    expect((await call(s.app, '/v1/notifications', { cookie: u.cookie })).json.unread).toBe(0);
    await post(`/v1/admin/tickets/${id}/close`, support.cookie);
    expect((await post(`/v1/tickets/${id}/messages`, u.cookie, { message: 'encore' })).status).toBe(409);
  });
});

describe('administration', () => {
  it('ouvre chaque liste à l’administrateur et cache les listes sensibles au support', async () => {
    const u = await signUp(s.app);
    await buy(s, u.cookie);
    const closed: string[] = [];
    for (const name of listNames) {
      expect((await call(s.app, `/v1/admin/lists/${name}?search=${encodeURIComponent(u.email)}&limit=5`, { cookie: admin.cookie })).status, name).toBe(200);
      if ((await call(s.app, `/v1/admin/lists/${name}`, { cookie: support.cookie })).status === 403) closed.push(name);
      expect((await call(s.app, `/v1/admin/lists/${name}`, { cookie: u.cookie })).status, name).toBe(403);
    }
    expect(closed.sort()).toEqual(['agent-actions', 'alerts', 'audit', 'emails']);
    expect((await call(s.app, '/v1/admin/lists/rien', { cookie: admin.cookie })).status).toBe(400);
    const { rows } = (await call(s.app, `/v1/admin/lists/orders?search=${encodeURIComponent(u.email)}`, { cookie: admin.cookie })).json;
    expect(rows).toMatchObject([{ offer: 'deux-10000', amount_eur: 13, status: 'paid' }]);
  });

  it('exporte en CSV pour un administrateur seulement, et le note', async () => {
    expect((await s.app.inject({ url: '/v1/admin/export/users', headers: { cookie: support.cookie } })).statusCode).toBe(403);
    for (const name of listNames.slice(0, 8)) {
      const r = await s.app.inject({ url: `/v1/admin/export/${name}`, headers: { cookie: admin.cookie } });
      expect([r.statusCode, r.headers['content-type']], name).toEqual([200, 'text/csv; charset=utf-8']);
    }
    const csv = (await s.app.inject({ url: '/v1/admin/export/users', headers: { cookie: admin.cookie } })).body;
    expect(csv).toContain(admin.email);
    expect(csv).not.toContain('argon2');
    expect((await call(s.app, '/v1/admin/lists/audit?search=' + encodeURIComponent(admin.email), { cookie: admin.cookie })).json.rows[0].action).toBe('admin.exported');
  });

  it('calcule des statistiques cohérentes avec la base', async () => {
    const { stats } = (await call(s.app, '/v1/admin/stats', { cookie: support.cookie })).json;
    const [n] = (await db.execute<{ n: number }>("select count(*)::int as n from users where role = 'trader'")).rows;
    expect(stats.users).toBe(n!.n);
    expect(stats.days).toHaveLength(30);
    expect(stats.testRevenueEur).toBeGreaterThanOrEqual(13);
  });

  it('empêche un administrateur de valider sa propre identité', async () => {
    expect((await post(`/v1/admin/users/${admin.id}/identity`, admin.cookie, { status: 'verified' })).status).toBe(409);
  });
});

describe('documentation et site', () => {
  it('décrit toutes les routes, et seulement elles', async () => {
    const routes = s.app.printRoutes({ commonPrefix: false, includeHooks: false });
    const all = new Set<string>();
    // printRoutes donne un arbre : on reconstruit chaque adresse complète.
    const stack: string[] = [];
    for (const line of routes.split('\n')) {
      const m = /^([│ ]*)(?:├──|└──) (\S+)(?: \(([A-Z, ]+)\))?/.exec(line);
      if (!m) continue;
      const depth = m[1]!.length / 4;
      stack.length = depth;
      stack.push(m[2]!);
      for (const method of (m[3] ?? '').split(', ')) if (['GET', 'POST', 'PATCH', 'PUT', 'DELETE'].includes(method)) all.add(`${method} ${stack.join('')}`);
    }
    const api = [...all].filter((r) => / \/(v1|health)\//.test(r)).sort();
    expect(api).toEqual(Object.keys(docs).sort());
    const doc = (await call(s.app, '/v1/openapi.json')).json;
    expect(doc.openapi).toBe('3.1.0');
    expect(doc.paths['/v1/orders/{id}/checkout'].post.requestBody.content['application/json'].schema.required).toContain('acceptTerms');
  });

  it('refuse sans session toutes les routes réservées', async () => {
    const id = '00000000-0000-4000-8000-000000000000';
    for (const [route, [, access]] of Object.entries(docs)) {
      if (access === 'public' || access === 'signature') continue;
      const [method, url] = route.split(' ') as ['GET', string];
      const target = url.replace(':name', 'users').replace(':key', 'support').replace(/:\w+/g, id);
      expect((await call(s.app, target, { method, ...((method as string) !== 'GET' && { body: {} }) })).status, route).toBe(401);
    }
  });

  it('refuse à un client toutes les routes de l’équipe, et au support celles des administrateurs', async () => {
    const u = await signUp(s.app);
    const id = '00000000-0000-4000-8000-000000000000';
    for (const [route, [, access]] of Object.entries(docs)) {
      if (!route.includes('/v1/admin/')) continue;
      const [method, url] = route.split(' ') as ['GET', string];
      const target = url.replace(':name', 'users').replace(':key', 'support').replace(/:\w+/g, id);
      const as = async (cookie: string) => (await call(s.app, target, { method, cookie, ...((method as string) !== 'GET' && { body: {} }) })).status;
      expect(await as(u.cookie), route).toBe(403);
      if (access === 'admin') expect(await as(support.cookie), route).toBe(403);
      else expect(await as(support.cookie), route).not.toBe(403);
    }
  });

  it('sert le site avec une politique de sécurité stricte, sans exposer d’autre fichier', async () => {
    const get = (url: string, app: FastifyInstance = s.app) => app.inject({ url });
    const home = await get('/');
    expect(home.statusCode).toBe(200);
    expect(home.headers['content-security-policy']).toMatch(/script-src 'self'(?!.*unsafe-inline.*script)/);
    expect(home.headers['content-security-policy']).not.toContain("script-src 'self' 'unsafe-inline'");
    expect((await get('/env.js')).body).toContain('"api":""');
    for (const url of ['/../backend/.env', '/%2e%2e/backend/.env', '/.env', '/../package.json', '/sous/dossier.js']) expect((await get(url)).statusCode, url).toBeGreaterThanOrEqual(400);
    expect(readFileSync('../site/env.js', 'utf8')).toContain('api:null');
  });

  it('compte les pages vues sans rien savoir du visiteur', async () => {
    const hit = (page: string) => s.app.inject({ method: 'POST', url: '/v1/visits', headers: { origin: ORIGIN, 'x-forwarded-for': newIp() }, payload: { page } });
    expect((await hit('accueil')).statusCode).toBe(204);
    expect((await hit('accueil')).statusCode).toBe(204);
    expect((await hit('<x>')).statusCode).toBe(400);
    expect((await db.select().from(pageViews).where(eq(pageViews.page, 'accueil')))[0]!.views).toBe(2);
  });
});
