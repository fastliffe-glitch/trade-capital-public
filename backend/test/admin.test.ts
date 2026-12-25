import { desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditLogs } from '../src/db/schema.js';
import { call, close, db, makeApp, pool, signUp } from './helpers.js';

let app: FastifyInstance;
let trader: Awaited<ReturnType<typeof signUp>>, support: typeof trader, admin: typeof trader;
beforeAll(async () => {
  app = await makeApp();
  [trader, support, admin] = [await signUp(app), await signUp(app, 'support'), await signUp(app, 'admin')];
});
afterAll(async () => (await app.close(), await close()));

const role = (cookie: string | undefined, id: string, r: string) => call(app, `/v1/admin/users/${id}/role`, { method: 'PATCH', cookie, body: { role: r } });

describe('permissions', () => {
  const reads = ['/v1/admin/users', '/v1/admin/accounts', '/v1/admin/audit-logs'];

  it('refuse toutes les routes administrateur sans session', async () => {
    for (const url of reads) expect((await call(app, url)).status, url).toBe(401);
    expect((await role(undefined, trader.id, 'admin')).status).toBe(401);
  });

  it('refuse toutes les routes administrateur à un trader, et le note', async () => {
    for (const url of reads) expect((await call(app, url, { cookie: trader.cookie })).status, url).toBe(403);
    expect((await role(trader.cookie, trader.id, 'admin')).status).toBe(403);
    expect((await call(app, `/v1/admin/users/${support.id}/status`, { method: 'PATCH', cookie: trader.cookie, body: { status: 'suspended' } })).status).toBe(403);
    const logs = await db.select().from(auditLogs).where(eq(auditLogs.actorId, trader.id)).orderBy(desc(auditLogs.id));
    expect(logs.filter((l) => l.action === 'admin.access_denied')).toHaveLength(5);
    expect((await call(app, '/v1/auth/me', { cookie: trader.cookie })).json.user.role).toBe('trader');
  });

  it('laisse le support lire, sans rien modifier ni lire le journal', async () => {
    expect((await call(app, '/v1/admin/users', { cookie: support.cookie })).status).toBe(200);
    expect((await call(app, '/v1/admin/accounts', { cookie: support.cookie })).status).toBe(200);
    expect((await call(app, '/v1/admin/audit-logs', { cookie: support.cookie })).status).toBe(403);
    expect((await role(support.cookie, trader.id, 'support')).status).toBe(403);
  });

  it('permet à un administrateur de changer un rôle et ferme les sessions concernées', async () => {
    const u = await signUp(app);
    expect((await role(admin.cookie, u.id, 'support')).json.user.role).toBe('support');
    expect((await call(app, '/v1/auth/me', { cookie: u.cookie })).status).toBe(401);
    const [log] = await db.select().from(auditLogs).where(eq(auditLogs.targetId, u.id)).orderBy(desc(auditLogs.id)).limit(1);
    expect(log).toMatchObject({ action: 'admin.role_changed', actorId: admin.id, actorRole: 'admin', success: true, metadata: { from: 'trader', to: 'support' } });
  });

  it('empêche un administrateur de changer son propre accès', async () => {
    expect((await role(admin.cookie, admin.id, 'trader')).status).toBe(409);
  });

  it('suspend un utilisateur tout de suite', async () => {
    const u = await signUp(app);
    const r = await call(app, `/v1/admin/users/${u.id}/status`, { method: 'PATCH', cookie: admin.cookie, body: { status: 'suspended' } });
    expect(r.json.user.status).toBe('suspended');
    expect((await call(app, '/v1/auth/me', { cookie: u.cookie })).status).toBe(401);
  });

  it('valide les paramètres et ne renvoie jamais les empreintes', async () => {
    const get = (q: string) => call(app, `/v1/admin/users?${q}`, { cookie: admin.cookie });
    expect((await get('limit=1000')).status).toBe(400);
    expect((await get('inconnu=1')).status).toBe(400);
    expect((await role(admin.cookie, 'pas-un-id', 'trader')).status).toBe(400);
    expect((await role(admin.cookie, trader.id, 'roi')).status).toBe(400);
    expect((await role(admin.cookie, '00000000-0000-4000-8000-000000000000', 'trader')).status).toBe(404);
    const list = await get(`search=${encodeURIComponent(trader.email)}`);
    expect(list.json.users).toHaveLength(1);
    expect(list.raw).not.toContain('argon');
  });

  it('traite une tentative d’injection comme du simple texte', async () => {
    for (const s of ["' OR '1'='1", "x'; DROP TABLE users; --", '%%']) {
      const r = await call(app, `/v1/admin/users?search=${encodeURIComponent(s)}`, { cookie: admin.cookie });
      expect([r.status, r.json.users.length], s).toEqual([200, 0]);
    }
    expect((await call(app, '/v1/admin/users', { cookie: admin.cookie })).json.users.length).toBeGreaterThan(0);
  });
});

describe('journal', () => {
  it('pagine et filtre pour un administrateur', async () => {
    const one = await call(app, '/v1/admin/audit-logs?limit=2', { cookie: admin.cookie });
    expect(one.json.logs).toHaveLength(2);
    const two = await call(app, `/v1/admin/audit-logs?limit=2&before=${one.json.nextBefore}`, { cookie: admin.cookie });
    expect(two.json.logs[0].id).toBeLessThan(one.json.logs[1].id);
    const f = await call(app, '/v1/admin/audit-logs?action=auth.register', { cookie: admin.cookie });
    expect(new Set(f.json.logs.map((l: { action: string }) => l.action))).toEqual(new Set(['auth.register']));
  });

  it('ne contient ni mot de passe, ni jeton, ni adresse e-mail', async () => {
    const { rows } = await pool.query('select coalesce(string_agg(a::text, $1), $2) as t from audit_logs a', ['\n', '']);
    expect(rows[0].t).not.toMatch(/phrase-de-test|argon2|@exemple\.fr/);
    expect(rows[0].t).not.toContain(admin.cookie.split('=')[1]);
  });

  it('ne peut être ni modifié, ni effacé, ni vidé', async () => {
    for (const q of ["update audit_logs set action='x'", 'delete from audit_logs', 'truncate audit_logs']) await expect(pool.query(q), q).rejects.toThrow('ajout seul');
  });
});
