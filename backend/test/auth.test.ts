import { desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditLogs, sessions, users } from '../src/db/schema.js';
import { call, close, db, makeApp, newEmail, newIp, PASSWORD, signUp } from './helpers.js';

let app: FastifyInstance;
beforeAll(async () => void (app = await makeApp()));
afterAll(async () => (await app.close(), await close()));

const body = (over = {}) => ({ email: newEmail(), password: PASSWORD, displayName: 'Zoé d’Arc', ageConfirmed: true, ...over });
const register = (b: object, ip?: string) => call(app, '/v1/auth/register', { body: b, ...(ip && { ip }) });
const login = (email: string, password = PASSWORD, ip?: string) => call(app, '/v1/auth/login', { body: { email, password }, ...(ip && { ip }) });
const me = (cookie?: string) => call(app, '/v1/auth/me', { cookie });

describe('inscription', () => {
  it('crée un trader connecté, sans renvoyer ni stocker le mot de passe', async () => {
    const b = body();
    const r = await register(b);
    expect(r.status).toBe(201);
    expect(r.json.user).toMatchObject({ email: b.email, role: 'trader' });
    expect(r.raw).not.toMatch(/password|argon/i);
    expect(r.setCookie).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/' });
    const [u] = await db.select().from(users).where(eq(users.id, r.json.user.id));
    expect(u!.passwordHash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(u!.emailVerifiedAt).toBeNull();
    const [s] = await db.select().from(sessions).where(eq(sessions.userId, u!.id));
    expect(s!.tokenHash).not.toBe(r.setCookie!.value);
    expect((await me(r.cookie)).status).toBe(200);
  });

  it('refuse une adresse déjà prise, même avec des majuscules', async () => {
    const b = body();
    await register(b);
    const r = await register({ ...b, email: b.email.toUpperCase() });
    expect([r.status, r.json.error.code]).toEqual([409, 'inscription_impossible']);
  });

  it('ne crée qu’un compte quand deux demandes arrivent en même temps', async () => {
    const b = body();
    const r = await Promise.all([register(b), register(b), register(b)]);
    expect(r.map((x) => x.status).sort()).toEqual([201, 409, 409]);
  });

  it.each([
    ['email', { email: 'pas-une-adresse' }],
    ['password', { password: 'court' }],
    ['password', { password: 'aaaaaaaaaaaaaaa' }],
    ['password', { password: 'motdepasse123' }],
    ['displayName', { displayName: '<script>' }],
    ['ageConfirmed', { ageConfirmed: false }],
    ['', { role: 'admin' }],
  ])('refuse une donnée invalide : %s %j', async (champ, over) => {
    const r = await register(body(over));
    expect([r.status, r.json.error.code]).toEqual([400, 'donnees_invalides']);
    expect(r.json.error.details[0].champ).toBe(champ);
  });
});

describe('connexion', () => {
  it('connecte avec le bon mot de passe et donne une nouvelle session', async () => {
    const u = await signUp(app);
    const r = await login(` ${u.email.toUpperCase()} `);
    expect(r.status).toBe(200);
    expect(r.cookie).not.toBe(u.cookie);
    expect((await me(r.cookie)).json.user.id).toBe(u.id);
  });

  it('donne la même réponse pour un mauvais mot de passe et un compte inconnu', async () => {
    const u = await signUp(app);
    const [bad, unknown] = [await login(u.email, 'mauvais-mot-de-passe'), await login(newEmail())];
    expect([bad.status, unknown.status]).toEqual([401, 401]);
    expect(bad.json.error.message).toBe(unknown.json.error.message);
    expect(bad.cookie).toBeUndefined();
    const [log] = await db.select().from(auditLogs).where(eq(auditLogs.action, 'auth.login_failed')).orderBy(desc(auditLogs.id)).limit(1);
    expect(log).toMatchObject({ success: false, actorId: null });
  });

  it('bloque après cinq essais, même avec le bon mot de passe', async () => {
    const u = await signUp(app);
    const ip = newIp();
    for (let i = 0; i < 5; i++) expect((await login(u.email, 'mauvais-mot-de-passe', ip)).status).toBe(401);
    expect((await login(u.email, PASSWORD, ip)).status).toBe(429);
    expect((await login(u.email)).status).toBe(200);
  });

  it('refuse un compte suspendu', async () => {
    const u = await signUp(app);
    await db.update(users).set({ status: 'suspended' }).where(eq(users.id, u.id));
    expect((await login(u.email)).status).toBe(401);
    expect((await me(u.cookie)).status).toBe(401);
  });
});

describe('sessions', () => {
  it('refuse une absence de session ou un jeton inventé', async () => {
    expect((await me()).status).toBe(401);
    expect((await me(`tc_session=${'A'.repeat(43)}`)).status).toBe(401);
    expect((await me(`tc_session=' OR 1=1 --`)).status).toBe(401);
  });

  it('refuse une session expirée', async () => {
    const u = await signUp(app);
    expect((await me(u.cookie)).status).toBe(200);
    await db.update(sessions).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(sessions.userId, u.id));
    expect((await me(u.cookie)).status).toBe(401);
  });

  it('refuse une session restée trop longtemps sans activité', async () => {
    const u = await signUp(app);
    await db.update(sessions).set({ lastSeenAt: new Date(Date.now() - 25 * 3600_000) }).where(eq(sessions.userId, u.id));
    expect((await me(u.cookie)).status).toBe(401);
  });

  it('donne une session plus courte aux administrateurs', async () => {
    const a = await signUp(app, 'admin');
    const [s] = await db.select().from(sessions).where(eq(sessions.userId, a.id)).orderBy(desc(sessions.createdAt)).limit(1);
    expect((s!.expiresAt.getTime() - s!.createdAt.getTime()) / 3600_000).toBeCloseTo(8, 1);
  });

  it('arrête la session côté serveur à la déconnexion', async () => {
    const u = await signUp(app);
    const second = (await login(u.email)).cookie;
    expect((await call(app, '/v1/auth/logout', { method: 'POST', cookie: u.cookie })).status).toBe(204);
    expect((await me(u.cookie)).status).toBe(401);
    expect((await me(second)).status).toBe(200);
    await call(app, '/v1/auth/logout-all', { method: 'POST', cookie: second });
    expect((await me(second)).status).toBe(401);
  });

  it('ferme les autres sessions après un changement de mot de passe', async () => {
    const u = await signUp(app);
    const other = (await login(u.email)).cookie;
    const change = (currentPassword: string) => call(app, '/v1/auth/password', { cookie: u.cookie, body: { currentPassword, newPassword: 'nouvelle-phrase-7hq2' } });
    expect((await change('mauvais-mot-de-passe')).status).toBe(400);
    expect((await change(PASSWORD)).status).toBe(204);
    expect([(await me(u.cookie)).status, (await me(other)).status]).toEqual([200, 401]);
    expect([(await login(u.email)).status, (await login(u.email, 'nouvelle-phrase-7hq2')).status]).toEqual([401, 200]);
  });
});
