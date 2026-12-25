import { createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { and, desc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditLogs, contestEntries, emails, orders, payments, payoutRequests, sessions, simulatedAccounts, users } from '../src/db/schema.js';
import { NowPaymentsProvider } from '../src/payments/nowpayments.js';
import { SandboxProvider } from '../src/payments/sandbox.js';
import { totpCode, totpStep } from '../src/security/totp.js';
import { payoutMethodSchema } from '../src/services/payout-method.js';
import { buy, call, checkoutBody, close, db, makeConfig, makeShop, newEmail, PASSWORD, signUp, type Shop } from './helpers.js';

let s: Shop, admin: Awaited<ReturnType<typeof signUp>>;
const post = (url: string, cookie: string | undefined, body: object = {}) => call(s.app, url, { cookie, body });
const linkFor = async (to: string, template: string) => {
  const [m] = await db.select().from(emails).where(and(eq(emails.recipient, to), eq(emails.template, template))).orderBy(desc(emails.createdAt)).limit(1);
  return m?.body?.text.match(/#\/[\w-]+\/([\w-]{43})/)?.[1];
};
beforeAll(async () => {
  s = await makeShop();
  admin = await signUp(s.app, 'admin');
});
afterAll(async () => (await s.app.close(), await close()));

const currentPassword = PASSWORD;

describe('changement d’adresse e-mail', () => {
  it('change seulement après le lien, ferme les sessions et prévient l’ancienne adresse', async () => {
    const u = await signUp(s.app);
    const next = newEmail();
    expect((await post('/v1/profile/email', u.cookie, { currentPassword: 'faux', newEmail: next })).status).toBe(400);
    expect((await post('/v1/profile/email', u.cookie, { currentPassword, newEmail: next })).status).toBe(202);
    expect((await call(s.app, '/v1/profile', { cookie: u.cookie })).json.profile.email).toBe(u.email);
    const token = await linkFor(next, 'change_email');
    expect(await db.select().from(emails).where(and(eq(emails.recipient, u.email), eq(emails.template, 'email_change_asked')))).toHaveLength(1);
    expect((await post('/v1/auth/change-email', undefined, { token })).status).toBe(204);
    expect((await post('/v1/auth/change-email', undefined, { token })).status).toBe(400);
    expect((await call(s.app, '/v1/auth/me', { cookie: u.cookie })).status).toBe(401);
    expect((await post('/v1/auth/login', undefined, { email: u.email, password: PASSWORD })).status).toBe(401);
    expect((await post('/v1/auth/login', undefined, { email: next, password: PASSWORD })).json.user.emailVerified).toBe(true);
  });

  it('ne dit pas si une adresse est prise, et un nouveau mot de passe annule la demande', async () => {
    const [u, other] = [await signUp(s.app), await signUp(s.app)];
    expect((await post('/v1/profile/email', u.cookie, { currentPassword, newEmail: other.email })).status).toBe(202);
    expect(await linkFor(other.email, 'change_email')).toBeUndefined();
    const next = newEmail();
    await post('/v1/profile/email', u.cookie, { currentPassword, newEmail: next });
    const token = await linkFor(next, 'change_email');
    expect((await post('/v1/auth/password', u.cookie, { currentPassword, newPassword: 'nouvelle-phrase-7h3k' })).status).toBe(204);
    expect((await post('/v1/auth/change-email', undefined, { token })).status).toBe(400);
  });
});

describe('codes de secours', () => {
  it('remplacent le téléphone, une seule fois chacun', async () => {
    const u = await signUp(s.app);
    const { secret } = (await post('/v1/auth/2fa/setup', u.cookie)).json;
    const { backupCodes: codes } = (await post('/v1/auth/2fa/enable', u.cookie, { code: totpCode(secret, totpStep()) })).json as { backupCodes: string[] };
    expect(new Set(codes).size).toBe(10);
    const login = (code: string) => post('/v1/auth/login', undefined, { email: u.email, password: PASSWORD, code });
    expect((await Promise.all([login(codes[0]!), login(codes[0]!)])).map((r) => r.status).sort()).toEqual([200, 401]);
    expect((await login(codes[1]!.toLowerCase().replaceAll('-', ''))).status).toBe(200);
    // Une action sensible demande aussi le second facteur.
    expect((await post('/v1/auth/2fa/backup-codes', u.cookie, { currentPassword })).json.error.code).toBe('code_requis');
    const fresh = (await post('/v1/auth/2fa/backup-codes', u.cookie, { currentPassword, code: codes[2] })).json.backupCodes;
    expect(fresh).toHaveLength(10);
    expect((await login(codes[3]!)).status).toBe(401);
    expect((await login(fresh[0])).status).toBe(200);
  });
});

describe('copie et suppression des données', () => {
  it('donne toutes les données de la personne, sans secret', async () => {
    const u = await signUp(s.app);
    await buy(s, u.cookie);
    await post('/v1/tickets', u.cookie, { subject: 'Une question', message: 'Bonjour à vous' });
    const r = await post('/v1/profile/export', u.cookie, { currentPassword });
    expect(r.json).toMatchObject({ profil: { email: u.email }, commandes: [{ status: 'paid' }], factures: [{ test: true }], support: [{ messages: [{ texte: 'Bonjour à vous' }] }] });
    expect(r.json.comptesSimules).toHaveLength(1);
    expect(r.raw).not.toMatch(/argon2|passwordHash|tokenHash|totpSecret/);
  });

  it('efface la personne et garde la facture', async () => {
    const u = await signUp(s.app);
    const { id, accountId } = await buy(s, u.cookie);
    await post('/v1/tickets', u.cookie, { subject: 'Une question', message: 'Bonjour à vous' });
    const draft = (await post('/v1/orders', u.cookie, { offer: 'deux-10000' })).json.order.id;
    expect((await post('/v1/profile/delete', u.cookie, { currentPassword })).status).toBe(400);
    expect((await post('/v1/profile/delete', u.cookie, { currentPassword, sure: true })).status).toBe(204);
    expect((await call(s.app, '/v1/auth/me', { cookie: u.cookie })).status).toBe(401);
    expect((await post('/v1/auth/login', undefined, { email: u.email, password: PASSWORD })).status).toBe(401);
    const [row] = await db.select().from(users).where(eq(users.id, u.id));
    expect(row).toMatchObject({ status: 'closed', displayName: 'Compte supprimé', country: null, email: `supprime-${u.id}@compte.invalid` });
    const [a] = await db.select().from(simulatedAccounts).where(eq(simulatedAccounts.id, accountId!));
    expect(a).toMatchObject({ status: 'closed', statusReason: 'suppression' });
    const kept = await db.select({ id: orders.id, status: orders.status, billing: orders.billing }).from(orders).where(eq(orders.userId, u.id));
    expect(kept.find((o) => o.id === id)).toMatchObject({ status: 'paid', billing: { city: 'Paris' } });
    expect(kept.find((o) => o.id === draft)).toMatchObject({ status: 'cancelled', billing: null });
    expect(await db.select().from(sessions).where(eq(sessions.userId, u.id))).toEqual([]);
    // Il ne reste que l'e-mail d'adieu, sans lien avec le compte. L'adresse peut servir de nouveau.
    expect((await db.select().from(emails).where(eq(emails.recipient, u.email))).map((m) => [m.template, m.userId])).toEqual([['account_deleted', null]]);
    expect((await post('/v1/auth/register', undefined, { email: u.email, password: PASSWORD, displayName: 'Retour', ageConfirmed: true })).status).toBe(201);
  });

  it('attend la fin d’un remboursement, et refuse un compte de l’équipe', async () => {
    const u = await signUp(s.app);
    const { id } = await buy(s, u.cookie);
    await post(`/v1/orders/${id}/withdraw`, u.cookie);
    expect((await post('/v1/profile/delete', u.cookie, { currentPassword, sure: true })).json.error.code).toBe('remboursement_en_cours');
    expect((await post('/v1/profile/delete', admin.cookie, { currentPassword, sure: true })).json.error.code).toBe('compte_equipe');
  });

  it('retire l’adresse IP du journal après 12 mois, et rien d’autre', async () => {
    const [old] = await db.insert(auditLogs).values({ action: 'auth.login', success: true, ip: '10.0.0.1', at: sql`now() - interval '13 months'` }).returning();
    const [recent] = await db.insert(auditLogs).values({ action: 'auth.login', success: true, ip: '10.0.0.1' }).returning();
    await expect(db.update(auditLogs).set({ ip: null }).where(eq(auditLogs.id, recent!.id))).rejects.toThrow();
    await expect(db.update(auditLogs).set({ ip: null, action: 'autre' }).where(eq(auditLogs.id, old!.id))).rejects.toThrow();
    const { jobs } = await import('../src/jobs/index.js');
    await jobs.find((j) => j.name === 'nettoyage')!.run(s.ctx);
    const rows = await db.select({ id: auditLogs.id, ip: auditLogs.ip }).from(auditLogs).where(sql`${auditLogs.id} in (${old!.id}, ${recent!.id})`);
    expect(new Map(rows.map((r) => [r.id, r.ip]))).toEqual(new Map([[old!.id, null], [recent!.id, '10.0.0.1']]));
  });
});

describe('moyen de versement', () => {
  const ok = { kind: 'usdt-tron', address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', holder: 'Camille Test' };
  it('refuse une adresse fausse', () => {
    const good = (kind: string, address: string) => payoutMethodSchema.safeParse({ kind, address, holder: 'Camille Test' }).success;
    expect(good('usdt-tron', ok.address)).toBe(true);
    expect(good('usdt-tron', ok.address.replace('q8Z', 'q9Z'))).toBe(false);
    expect(good('usdc-polygon', '0x' + 'a'.repeat(40))).toBe(true);
    expect(good('usdc-polygon', ok.address)).toBe(false);
    // IBAN d'exemple publié par la norme.
    expect(good('virement', 'FR14 2004 1010 0505 0001 3M02 606')).toBe(true);
    expect(good('virement', 'FR14 2004 1010 0505 0001 3M02 607')).toBe(false);
  });

  it('garde l’adresse chiffrée et ne la montre qu’à un administrateur, avec une trace', async () => {
    const u = await signUp(s.app);
    expect((await post('/v1/profile/payout-method', u.cookie, { currentPassword: 'faux', method: ok })).status).toBe(400);
    expect((await post('/v1/profile/payout-method', u.cookie, { currentPassword, method: ok })).json.method).toEqual({ kind: 'usdt-tron', address: 'TR7N…Lj6t', holder: 'Camille Test' });
    const [row] = await db.select().from(users).where(eq(users.id, u.id));
    expect(row!.payoutMethod).not.toContain(ok.address);
    const { accountId } = await buy(s, u.cookie);
    const [p] = await db.insert(payoutRequests).values({ accountId: accountId!, userId: u.id, gainCents: 100, amountCents: 80, destination: row!.payoutMethod }).returning();
    const support = await signUp(s.app, 'support');
    expect((await call(s.app, `/v1/admin/payouts/${p!.id}`, { cookie: support.cookie })).status).toBe(403);
    expect((await call(s.app, `/v1/admin/payouts/${p!.id}`, { cookie: admin.cookie })).json.payout.destination).toMatchObject(ok);
    expect(await db.select().from(auditLogs).where(and(eq(auditLogs.action, 'admin.payout_viewed'), eq(auditLogs.targetId, p!.id)))).toHaveLength(1);
    expect((await post('/v1/profile/delete', u.cookie, { currentPassword, sure: true })).json.error.code).toBe('versement_en_cours');
  });
});

describe('carte, PayPal et crypto', () => {
  it('garde le moyen choisi et ouvre une nouvelle page si le client en change', async () => {
    const u = await signUp(s.app);
    const { id } = (await post('/v1/orders', u.cookie, { offer: 'deux-10000' })).json.order;
    expect((await call(s.app, `/v1/orders/${id}`, { cookie: u.cookie })).json.methods).toEqual(['carte', 'paypal', 'crypto']);
    const pay = async (method: string) => (await post(`/v1/orders/${id}/checkout`, u.cookie, { ...checkoutBody, method })).json.url as string;
    const [card, again, paypal] = [await pay('carte'), await pay('carte'), await pay('paypal')];
    expect([card === again, card === paypal]).toEqual([true, false]);
    expect((await s.app.inject({ url: new URL(paypal).pathname })).body).toContain('PayPal');
    expect((await db.select({ m: payments.method, s: payments.status }).from(payments).where(eq(payments.orderId, id)).orderBy(payments.createdAt))).toEqual([{ m: 'carte', s: 'expired' }, { m: 'paypal', s: 'created' }]);
    expect((await post(`/v1/orders/${id}/checkout`, u.cookie, { ...checkoutBody, method: 'cheque' })).status).toBe(400);
  });

  it('refuse une clé NOWPayments en production, ou un autre serveur', () => {
    const base = { NOWPAYMENTS_API_KEY: 'cle', NOWPAYMENTS_IPN_SECRET: 'secret' };
    expect(() => makeConfig({ NOWPAYMENTS_API_KEY: 'cle' })).toThrow('NOWPAYMENTS_IPN_SECRET');
    expect(() => makeConfig({ ...base, NOWPAYMENTS_URL: 'https://api.nowpayments.io/v1' })).toThrow('NOWPAYMENTS_URL');
    expect(() => makeConfig({ ...base, NODE_ENV: 'production', APP_ENV: 'production' })).toThrow('NOWPAYMENTS_API_KEY');
    expect(makeConfig(base).NOWPAYMENTS_URL).toContain('sandbox');
  });
});

// Faux serveur NOWPayments, d'après leur documentation. Il prouve notre code, pas la vraie connexion.
describe('NOWPayments', () => {
  let server: Server, shop: Shop, asked: Record<string, unknown>, status = 200;
  const secret = 'secret-ipn-de-test';
  beforeAll(async () => {
    server = createServer((req, res) => {
      let raw = '';
      req.on('data', (d) => (raw += d));
      req.on('end', () => {
        asked = { ...JSON.parse(raw), key: req.headers['x-api-key'], path: req.url };
        res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ id: 4522625843, invoice_url: 'https://sandbox.nowpayments.io/payment/?iid=4522625843' }));
      });
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const crypto = new NowPaymentsProvider({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, apiKey: 'cle-de-test', ipnSecret: secret, publicUrl: 'https://exemple.fr' });
    shop = await makeShop({}, { payments: [crypto, new SandboxProvider(makeConfig(), ['carte', 'paypal'])] });
  });
  afterAll(async () => (await shop.app.close(), server.close()));

  const ipn = (over: object = {}, key = secret) => {
    const body = { payment_status: 'finished', payment_id: 5077125051, invoice_id: 4522625843, price_amount: 13, price_currency: 'eur', pay_currency: 'usdttrc20', actually_paid: 14.02, order_id: asked.order_id, fee: { currency: 'usdt', depositFee: 0.1, serviceFee: 0 }, ...over } as Record<string, unknown>;
    const flat = Object.fromEntries(Object.keys(body).sort().map((k) => [k, body[k] && typeof body[k] === 'object' ? Object.fromEntries(Object.entries(body[k]).sort(([a], [b]) => (a < b ? -1 : 1))) : body[k]]));
    return shop.app.inject({ method: 'POST', url: '/v1/webhooks/nowpayments', headers: { 'content-type': 'application/json', 'x-nowpayments-sig': createHmac('sha512', key).update(JSON.stringify(flat)).digest('hex') }, payload: JSON.stringify(body) });
  };
  const start = async () => {
    const u = await signUp(shop.app);
    const { id } = (await call(shop.app, '/v1/orders', { cookie: u.cookie, body: { offer: 'deux-10000' } })).json.order;
    const r = await call(shop.app, `/v1/orders/${id}/checkout`, { cookie: u.cookie, body: { ...checkoutBody, method: 'crypto' } });
    return { u, id, r };
  };

  it('livre le compte après une notification signée, une seule fois', async () => {
    const { u, id, r } = await start();
    expect(r.json.url).toContain('sandbox.nowpayments.io');
    expect(asked).toMatchObject({ key: 'cle-de-test', path: '/v1/invoice', price_amount: 13, price_currency: 'eur', ipn_callback_url: 'https://exemple.fr/v1/webhooks/nowpayments' });
    expect((await ipn({}, 'autre')).statusCode).toBe(400);
    expect((await ipn({ payment_status: 'confirming' })).json().outcome).toBe('ignore');
    expect((await ipn({ payment_status: 'partially_paid' })).json().outcome).toBe('partiel');
    expect((await ipn({ price_amount: 1 })).json().outcome).toBe('montant_different');
    expect((await ipn({ payment_id: 5077125052 })).json().outcome).toBe('paye');
    expect((await ipn({ payment_id: 5077125052 })).json().outcome).toBe('deja_traite');
    const o = (await call(shop.app, `/v1/orders/${id}`, { cookie: u.cookie })).json;
    expect([o.order.status, typeof o.accountId]).toEqual(['paid', 'string']);

    // Remboursement : accepté, fait à la main par l'équipe, puis confirmé avec sa référence.
    const ask = await call(shop.app, `/v1/admin/orders/${id}/refund`, { cookie: admin.cookie, body: { amountCents: 1300, reason: 'test' } });
    const review = (body: object) => call(shop.app, `/v1/admin/refunds/${ask.json.refund.id}/review`, { cookie: admin.cookie, body });
    expect((await review({ action: 'confirm', reference: 'tx-1' })).status).toBe(409);
    expect((await review({ action: 'approve' })).json.status).toBe('processing');
    expect((await review({ action: 'confirm', reference: 'tx-1' })).json.status).toBe('succeeded');
    expect((await db.select().from(payments).where(eq(payments.orderId, id)))[0]).toMatchObject({ provider: 'nowpayments', method: 'crypto', status: 'refunded', live: false });
  });

  it('dit que le paiement est indisponible si leur serveur est en panne', async () => {
    status = 500;
    expect((await start()).r.status).toBe(502);
    status = 200;
  });
});

it('retire le pseudo d’un concours à la suppression', async () => {
  const u = await signUp(s.app);
  const c = await post('/v1/admin/contests', admin.cookie, { name: 'Concours suppression', startsAt: new Date(Date.now() - 1000).toISOString(), endsAt: new Date(Date.now() + 86_400_000).toISOString(), places: 5 });
  const id = c.json.contest?.id ?? c.json.id;
  expect((await post(`/v1/contests/${id}/join`, u.cookie, { alias: `pseudo${Date.now() % 1e6}` })).status).toBe(201);
  expect((await post('/v1/profile/delete', u.cookie, { currentPassword, sure: true })).status).toBe(204);
  expect(await db.select().from(contestEntries).where(eq(contestEntries.userId, u.id))).toEqual([]);
});
