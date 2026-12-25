import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readSiteConfig, syncCatalog } from '../src/catalog-sync.js';
import { accountRules, auditLogs, offers, orders, simulatedAccounts } from '../src/db/schema.js';
import { call, close, db, makeApp, pool, signUp } from './helpers.js';

const site = readSiteConfig(fileURLToPath(new URL('../../site/config.js', import.meta.url)));
let app: FastifyInstance;
beforeAll(async () => void (app = await makeApp()));
afterAll(async () => (await app.close(), await close()));

const create = (cookie: string | undefined, body: object) => call(app, '/v1/accounts', { cookie, body });
const order = (cookie: string | undefined, offer: string) => call(app, '/v1/orders', { cookie, body: { offer } });

describe('compte simulé', () => {
  it('crée un essai avec les règles du site et le note au journal', async () => {
    const u = await signUp(app);
    const r = await create(u.cookie, { formula: 'deux', size: 50000 });
    expect(r.status).toBe(201);
    expect(r.json.account).toMatchObject({
      kind: 'trial', status: 'active', phase: 1, simulated: true, simulatedSize: 50000, simulatedBalance: 50000, tradingConnected: false,
      rules: { targetsBps: [1000, 500], dailyLossBps: 500, maxLossBps: 1000, trail: 'none', minTradingDays: 4, bestDayBps: null, profitShareBps: 8000, payoutCapBps: 200, firstPayoutDays: 14 },
    });
    const logs = await db.select().from(auditLogs).where(and(eq(auditLogs.action, 'account.created'), eq(auditLogs.targetId, r.json.account.id)));
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ actorId: u.id, success: true, targetType: 'simulated_account', metadata: { kind: 'trial', formula: 'deux', size: 50000 } });
  });

  it('remplace l’essai en cours et garde un seul essai actif, même en parallèle', async () => {
    const u = await signUp(app);
    const all = await Promise.all([10000, 25000, 50000, 100000].map((size) => create(u.cookie, { formula: 'une', size })));
    expect(all.map((r) => r.status)).toEqual([201, 201, 201, 201]);
    const { json } = await call(app, '/v1/accounts', { cookie: u.cookie });
    expect(json.accounts).toHaveLength(4);
    expect(json.accounts.filter((a: { status: string }) => a.status === 'active')).toHaveLength(1);
  });

  it('refuse les données invalides et les tailles absentes', async () => {
    const u = await signUp(app);
    for (const b of [{}, { formula: 'autre', size: 10000 }, { formula: 'deux', size: '10000' }, { formula: 'deux', size: -1 }, { formula: 'deux', size: 12345 }, { formula: 'direct', size: 200000 }, { formula: 'deux', size: 10000, kind: 'challenge' }])
      expect((await create(u.cookie, b)).status, JSON.stringify(b)).toBe(400);
    expect((await create(undefined, { formula: 'deux', size: 10000 })).status).toBe(401);
  });

  it('cache les comptes des autres', async () => {
    const [a, b] = [await signUp(app), await signUp(app)];
    const { id } = (await create(a.cookie, { formula: 'direct', size: 10000 })).json.account;
    expect((await call(app, `/v1/accounts/${id}`, { cookie: a.cookie })).status).toBe(200);
    expect((await call(app, `/v1/accounts/${id}`, { cookie: b.cookie })).status).toBe(404);
    expect((await call(app, '/v1/accounts', { cookie: b.cookie })).json.accounts).toEqual([]);
  });

  it('refuse dans la base un challenge sans commande ou lié à la commande d’un autre', async () => {
    const [a, b] = [await signUp(app), await signUp(app)];
    const o = (await order(a.cookie, 'deux-10000')).json.order;
    const [rule] = await db.select().from(accountRules).where(and(eq(accountRules.formula, 'deux'), eq(accountRules.active, true)));
    const row = { userId: b.id, rulesId: rule!.id, kind: 'challenge' as const, sizeCents: 1_000_000, balanceCents: 1_000_000, dayStartCents: 1_000_000, peakCents: 1_000_000, equityCents: 1_000_000, lowestEquityCents: 1_000_000, minTradingDays: 4, profitShareBps: 8000, payoutCapCents: 20_000 };
    await expect(db.insert(simulatedAccounts).values(row)).rejects.toThrow();
    await expect(db.insert(simulatedAccounts).values({ ...row, orderId: o.id })).rejects.toThrow();
  });
});

describe('commandes', () => {
  it('crée un brouillon au prix de la base, sans paiement', async () => {
    const u = await signUp(app);
    const r = await order(u.cookie, 'deux-100000');
    expect(r.status).toBe(201);
    expect(r.json.order).toMatchObject({ status: 'draft', amountCents: 8900, currency: 'EUR', paymentAvailable: false });
    expect((await call(app, '/v1/orders', { cookie: u.cookie, body: { offer: 'deux-100000', amountCents: 1 } })).status).toBe(400);
  });

  it('refuse les offres « Bientôt » et inconnues', async () => {
    const u = await signUp(app);
    expect((await order(u.cookie, 'une-10000')).json.error.code).toBe('offre_bientot');
    expect((await order(u.cookie, 'deux-200000')).status).toBe(409);
    expect((await order(u.cookie, 'deux-1')).status).toBe(400);
  });

  it('donne l’offre de bienvenue une seule fois, même en parallèle', async () => {
    const u = await signUp(app);
    const r = await Promise.all([1, 2, 3].map(() => order(u.cookie, 'bienvenue-50000')));
    expect(r.map((x) => x.status).sort()).toEqual([201, 409, 409]);
    const first = r.find((x) => x.status === 201)!.json.order;
    expect(first.amountCents).toBe(999);
    expect((await call(app, `/v1/orders/${first.id}/cancel`, { method: 'POST', cookie: u.cookie })).status).toBe(204);
    expect((await order(u.cookie, 'bienvenue-50000')).status).toBe(201);
  });

  it('réserve la bienvenue au premier challenge et protège les commandes des autres', async () => {
    const [u, other] = [await signUp(app), await signUp(app)];
    const { id } = (await order(u.cookie, 'deux-10000')).json.order;
    expect((await call(app, `/v1/orders/${id}/cancel`, { method: 'POST', cookie: other.cookie })).status).toBe(404);
    await db.update(orders).set({ status: 'paid', paymentProvider: 'test', paymentReference: id, paidAt: new Date() }).where(eq(orders.id, id));
    expect((await order(u.cookie, 'bienvenue-50000')).json.error.code).toBe('bienvenue_indisponible');
  });

  it('refuse dans la base une commande payée sans preuve de paiement', async () => {
    const u = await signUp(app);
    const { id } = (await order(u.cookie, 'deux-10000')).json.order;
    await expect(pool.query("update orders set status='paid' where id=$1", [id])).rejects.toThrow('orders_paid_proof');
  });
});

describe('catalogue', () => {
  it('reprend exactement les prix de site/config.js', async () => {
    const { json } = await call(app, '/v1/catalog');
    expect(json.salesOpen).toBe(false);
    const got = Object.fromEntries(json.offers.map((o: { code: string; priceCents: number | null }) => [o.code, o.priceCents]));
    const want: Record<string, number | null> = { [`bienvenue-${site.welcome.size}`]: Math.round(site.welcome.price * 100) };
    for (const [k, f] of Object.entries(site.formulas)) for (const [s, p] of Object.entries(f.prices)) want[`${k}-${s}`] = p === null ? null : Math.round(p * 100);
    expect(got).toEqual(want);
    expect(json.offers.find((o: { kind: string }) => o.kind === 'welcome').payoutCap).toBe(250);
  });

  it('ne change rien au second passage, puis crée une version sans toucher aux anciens comptes', async () => {
    expect((await syncCatalog(db, site)).changes).toBe(0);
    const u = await signUp(app);
    const before = (await create(u.cookie, { formula: 'deux', size: 10000 })).json.account;
    const next = structuredClone(site);
    next.formulas.deux!.daily = 0.04;
    next.formulas.deux!.prices['10000'] = 22;
    try {
      expect((await syncCatalog(db, next)).changes).toBeGreaterThan(0);
      const after = (await call(app, `/v1/accounts/${before.id}`, { cookie: u.cookie })).json.account;
      expect(after.rules).toEqual(before.rules);
      expect((await create(u.cookie, { formula: 'deux', size: 10000 })).json.account.rules).toMatchObject({ version: before.rules.version + 1, dailyLossBps: 400 });
      const active = await db.select().from(offers).where(and(eq(offers.code, 'deux-10000'), eq(offers.active, true)));
      expect(active.map((o) => o.priceCents)).toEqual([2200]);
    } finally {
      await syncCatalog(db, site);
    }
  });
});
