import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { accountEvents, auditLogs, emails, invoices, orders, payments, simulatedAccounts, users, vouchers } from '../src/db/schema.js';
import { grantReferralVouchers } from '../src/services/orders.js';
import { PASSWORD, account, billing, buy, call, checkoutBody, close, DAY, db, makeShop, pay, pool, signUp, trade, type Shop } from './helpers.js';

let s: Shop;
let admin: Awaited<ReturnType<typeof signUp>>;
beforeAll(async () => {
  s = await makeShop();
  admin = await signUp(s.app, 'admin');
});
afterAll(async () => (await s.app.close(), await close()));

const post = (url: string, cookie: string, body?: object) => call(s.app, url, { method: 'POST', cookie, ...(body && { body }) });
const accountsOf = async (cookie: string) => (await call(s.app, '/v1/accounts', { cookie })).json.accounts as Array<{ id: string; kind: string; phase: number; status: string; statusReason: string | null }>;
/** Fait passer un minuit entre deux jours tradés. */
const nextDay = () => void (s.clock.offset += DAY);

describe('essai gratuit', () => {
  it('demande une adresse vérifiée', async () => {
    const u = await signUp(s.app);
    await db.update(users).set({ emailVerifiedAt: null }).where(eq(users.id, u.id));
    expect((await post('/v1/accounts', u.cookie, { formula: 'deux', size: 10000 })).json.error.code).toBe('email_non_verifie');
    expect((await post('/v1/orders', u.cookie, { offer: 'deux-10000' })).json.error.code).toBe('email_non_verifie');
  });

  it('dure 14 jours, avec la moitié de l’objectif et des jours, puis se réussit sans versement', async () => {
    const u = await signUp(s.app);
    const a = (await post('/v1/accounts', u.cookie, { formula: 'deux', size: 10000 })).json.account;
    expect(a).toMatchObject({ target: 500, minTradingDays: 2, platform: 'simulateur', status: 'active' });
    expect(Math.round((Date.parse(a.expiresAt) - Date.now()) / DAY)).toBe(14);
    await trade(s, u.cookie, a.id, 300);
    nextDay();
    await trade(s, u.cookie, a.id, 250);
    expect((await account(s, u.cookie, a.id)).account.status).toBe('passed');
    expect(await accountsOf(u.cookie)).toHaveLength(1);
    expect((await post('/v1/payouts', u.cookie, { accountId: a.id })).json.error.code).toBe('versement_impossible');
  });
});

describe('du paiement au versement', () => {
  it('mène un client du challenge payé jusqu’au versement', async () => {
    const u = await signUp(s.app);
    const bought = await buy(s, u.cookie, 'deux-10000');
    expect(bought.status).toBe('paid');
    let list = await accountsOf(u.cookie);
    expect(list).toMatchObject([{ kind: 'challenge', phase: 1, status: 'active' }]);
    // Phase 1 : 10 % en au moins 4 jours.
    for (const d of [300, 300, 300]) (await trade(s, u.cookie, list[0]!.id, d), nextDay());
    expect((await account(s, u.cookie, list[0]!.id)).metrics).toMatchObject({ gain: 900, tradedDays: 3 });
    await trade(s, u.cookie, list[0]!.id, 150);
    // Phase 2 : 5 % en au moins 4 jours, sur un nouveau compte.
    list = await accountsOf(u.cookie);
    expect(list.map((a) => [a.kind, a.phase, a.status])).toEqual([['challenge', 2, 'active'], ['challenge', 1, 'passed']]);
    for (const d of [150, 150, 150, 100]) (await trade(s, u.cookie, list[0]!.id, d), nextDay());
    // Compte récompensé : identité, puis contrôle d'un administrateur.
    const rewarded = (await accountsOf(u.cookie))[0]!;
    expect(rewarded).toMatchObject({ kind: 'rewarded', status: 'pending', statusReason: 'attente_identite' });
    expect((await post(`/v1/admin/accounts/${rewarded.id}/validate`, admin.cookie)).status).toBe(409);
    await post(`/v1/admin/users/${u.id}/identity`, admin.cookie, { status: 'verified' });
    expect((await accountsOf(u.cookie))[0]!.statusReason).toBe('attente_validation');
    expect((await post(`/v1/admin/accounts/${rewarded.id}/validate`, admin.cookie)).json.status).toBe('active');

    await trade(s, u.cookie, rewarded.id, 200);
    const early = (await call(s.app, '/v1/payouts', { cookie: u.cookie })).json.available[0];
    expect(early).toMatchObject({ gain: 200, amount: 160 });
    expect(early.blocker).toContain('14 jours');
    await db.update(simulatedAccounts).set({ firstTradeAt: new Date(Date.now() - 15 * DAY) }).where(eq(simulatedAccounts.id, rewarded.id));
    expect((await post('/v1/payouts', u.cookie, { accountId: rewarded.id })).json.error.message).toContain('où recevoir');
    await post('/v1/profile/payout-method', u.cookie, { currentPassword: PASSWORD, method: { kind: 'usdc-polygon', address: `0x${'a'.repeat(40)}`, holder: 'Camille Test' } });
    const p = await post('/v1/payouts', u.cookie, { accountId: rewarded.id });
    expect(p.json.payout).toMatchObject({ amount: 160, status: 'requested' });
    expect((await post('/v1/payouts', u.cookie, { accountId: rewarded.id })).status).toBe(409);
    // Pendant le contrôle, le compte est gelé.
    expect((await post(`/v1/accounts/${rewarded.id}/positions`, u.cookie, { symbol: 'EURUSD', side: 'buy', lots: 0.1 })).json.error.code).toBe('versement_en_cours');
    const review = (body: object, cookie = admin.cookie) => post(`/v1/admin/payouts/${p.json.payout.id}/review`, cookie, body);
    expect((await review({ action: 'pay', reference: 'VIR-1' })).status).toBe(409);
    expect((await review({ action: 'approve' }, u.cookie)).status).toBe(403);
    expect((await review({ action: 'approve' })).status).toBe(200);
    expect((await review({ action: 'pay' })).status).toBe(400);
    expect((await review({ action: 'pay', reference: 'VIR-1' })).status).toBe(200);
    const after = await account(s, u.cookie, rewarded.id);
    expect(after.account).toMatchObject({ status: 'active', simulatedBalance: 10000, paidOut: 160 });

    // Plafond de 2 % : il reste 40 $, puis le compte se termine.
    await trade(s, u.cookie, rewarded.id, 300);
    const last = await post('/v1/payouts', u.cookie, { accountId: rewarded.id });
    expect(last.json.payout.amount).toBe(40);
    for (const body of [{ action: 'approve' }, { action: 'pay', reference: 'VIR-2' }]) expect((await post(`/v1/admin/payouts/${last.json.payout.id}/review`, admin.cookie, body)).status).toBe(200);
    expect((await account(s, u.cookie, rewarded.id)).account).toMatchObject({ status: 'closed', statusReason: 'plafond_atteint', paidOut: 200 });

    const sent = (await db.select({ t: emails.template }).from(emails).where(eq(emails.userId, u.id))).map((x) => x.t);
    for (const t of ['welcome', 'verify_email', 'order_confirmed', 'account_ready', 'stage_passed', 'account_waiting', 'identity', 'payout_requested', 'payout_reviewed', 'account_closed']) expect(sent, t).toContain(t);
    const kinds = (await db.select({ k: accountEvents.kind }).from(accountEvents).where(eq(accountEvents.accountId, rewarded.id)).orderBy(accountEvents.id)).map((x) => x.k);
    expect(kinds).toEqual(['cree', 'en_attente', 'en_attente', 'ouvert', 'premiere_position', 'versement_demande', 'versement_paye', 'versement_demande', 'versement_paye', 'ferme']);
    await expect(pool.query('delete from account_events where account_id=$1', [rewarded.id])).rejects.toThrow('ajout seul');
  });

  it('arrête le compte à la limite, ferme les positions et garde la trace', async () => {
    const u = await signUp(s.app);
    const { accountId } = await buy(s, u.cookie, 'deux-10000');
    s.clock.offset += 1000;
    await post(`/v1/accounts/${accountId}/positions`, u.cookie, { symbol: 'EURUSD', side: 'buy', lots: 1 });
    s.market.prices.EURUSD = 1.0949;
    s.clock.offset += 2000;
    const v = await account(s, u.cookie, accountId!);
    s.market.prices.EURUSD = 1.1;
    expect(v.account).toMatchObject({ status: 'failed', statusReason: 'perte_jour', simulatedBalance: 9490 });
    expect(v.positions).toEqual([]);
    const [e] = await db.select().from(accountEvents).where(and(eq(accountEvents.accountId, accountId!), eq(accountEvents.kind, 'violation')));
    expect(e!.data).toEqual({ regle: 'perte_jour', valeur: 9490, limite: 9500, solde: 9490 });
    expect((await post(`/v1/accounts/${accountId}/positions`, u.cookie, { symbol: 'EURUSD', side: 'buy', lots: 0.1 })).json.error.code).toBe('compte_arrete');
  });

  it('exécute le stop et refuse les ordres impossibles ou venus d’un autre client', async () => {
    const [u, other] = [await signUp(s.app), await signUp(s.app)];
    const { accountId } = await buy(s, u.cookie, 'deux-10000');
    const open = (body: object, cookie = u.cookie) => post(`/v1/accounts/${accountId}/positions`, cookie, { symbol: 'EURUSD', side: 'buy', lots: 0.5, ...body });
    s.clock.offset += 1000;
    for (const b of [{ lots: 0 }, { lots: 0.015 }, { lots: -1 }, { symbol: 'RIEN' }, { stopLoss: 1.2 }, { takeProfit: 1 }, { lots: 50 }, { openPrice: 1 }, { pnl: 5000 }]) expect((await open(b)).status, JSON.stringify(b)).toBe(400);
    expect((await open({}, other.cookie)).status).toBe(404);
    const p = (await open({ stopLoss: 1.098, takeProfit: 1.105 })).json.position;
    expect((await post(`/v1/accounts/${accountId}/positions/${p.id}/close`, other.cookie)).status).toBe(404);
    s.market.prices.EURUSD = 1.0979;
    s.clock.offset += 2000;
    await account(s, u.cookie, accountId!);
    s.market.prices.EURUSD = 1.1;
    const h = (await call(s.app, `/v1/accounts/${accountId}/history`, { cookie: u.cookie })).json;
    expect(h.trades).toMatchObject([{ closeReason: 'stop', pnl: -105 }]);
    expect(h.days.at(-1)).toMatchObject({ opened: 1, pnl: -105 });
    expect((await call(s.app, `/v1/accounts/${accountId}/history`, { cookie: other.cookie })).status).toBe(404);
  });

  it('ouvre le compte de bienvenue après la vérification d’identité', async () => {
    const u = await signUp(s.app);
    await buy(s, u.cookie, 'bienvenue-50000');
    expect(await accountsOf(u.cookie)).toMatchObject([{ kind: 'challenge', status: 'pending', statusReason: 'attente_identite' }]);
    await post(`/v1/admin/users/${u.id}/identity`, admin.cookie, { status: 'verified' });
    expect(await accountsOf(u.cookie)).toMatchObject([{ status: 'active' }]);
    const [a] = await db.select().from(simulatedAccounts).where(eq(simulatedAccounts.userId, u.id));
    expect(a!.payoutCapCents).toBe(25_000);
  });

  it('attend 14 jours si le client n’a pas demandé un départ immédiat', async () => {
    const u = await signUp(s.app);
    await buy(s, u.cookie, 'deux-10000', { earlyStart: false });
    expect(await accountsOf(u.cookie)).toMatchObject([{ status: 'pending', statusReason: 'delai_retractation' }]);
  });
});

describe('paiement', () => {
  const draft = async (cookie: string, offer = 'deux-10000') => (await post('/v1/orders', cookie, { offer })).json.order.id as string;

  it('exige les accords et des données de facturation correctes', async () => {
    const u = await signUp(s.app);
    const id = await draft(u.cookie);
    for (const b of [{ acceptTerms: false }, { understandSimulated: false }, { platform: 'mt5' }, { platform: 'tradelocker' }, { amountCents: 1 }, { billing: { ...billing, lastName: '<script>' } }, { billing: { ...billing, country: 'France' } }])
      expect((await post(`/v1/orders/${id}/checkout`, u.cookie, { ...checkoutBody, ...b })).status, JSON.stringify(b)).toBe(400);
    const other = await signUp(s.app);
    expect((await post(`/v1/orders/${id}/checkout`, other.cookie, checkoutBody)).status).toBe(404);
  });

  it('garde la même page pour deux clics, et note un échec sans livrer', async () => {
    const u = await signUp(s.app);
    const id = await draft(u.cookie);
    const [a, b] = [await post(`/v1/orders/${id}/checkout`, u.cookie, checkoutBody), await post(`/v1/orders/${id}/checkout`, u.cookie, checkoutBody)];
    expect(a.json.url).toBe(b.json.url);
    const page = await s.app.inject({ url: new URL(a.json.url).pathname });
    expect(page.body).toContain('aucun argent réel');
    await pay(s, a.json.url, 'echec');
    expect(await accountsOf(u.cookie)).toEqual([]);
    // Le client peut réessayer : une nouvelle page est créée.
    const again = await post(`/v1/orders/${id}/checkout`, u.cookie, checkoutBody);
    expect(again.json.url).not.toBe(a.json.url);
    await pay(s, again.json.url);
    expect((await call(s.app, `/v1/orders/${id}`, { cookie: u.cookie })).json.order.status).toBe('paid');
  });

  it('refuse une notification non signée, modifiée ou trop vieille', async () => {
    const u = await signUp(s.app);
    const id = await draft(u.cookie);
    const { url } = (await post(`/v1/orders/${id}/checkout`, u.cookie, checkoutBody)).json;
    const paymentId = new URL(url).pathname.split('/').at(-1)!;
    const sandbox = s.ctx.payments[0] as import('../src/payments/sandbox.js').SandboxProvider;
    const body = JSON.stringify({ id: 'evt-faux', type: 'bac.ok', kind: 'paid', live: false, paymentId, checkoutId: `bac_${paymentId}`, reference: 'x', amountCents: 1300, currency: 'EUR' });
    const send = (payload: string, signature?: string) => s.app.inject({ method: 'POST', url: '/v1/webhooks/sandbox', headers: { 'content-type': 'application/json', ...(signature && { 'x-sandbox-signature': signature }) }, payload });
    expect((await send(body)).statusCode).toBe(400);
    expect((await send(body, 't=1,v1=' + '0'.repeat(64))).statusCode).toBe(400);
    expect((await send(body.replace('1300', '1'), sandbox.sign(body))).statusCode).toBe(400);
    expect((await send(body, sandbox.sign(body, Date.now() - 600_000))).statusCode).toBe(400);
    expect(await accountsOf(u.cookie)).toEqual([]);
    // Signée mais avec un autre montant : rien n'est livré et l'équipe est prévenue.
    const wrong = body.replace('1300', '1');
    expect((await send(wrong, sandbox.sign(wrong))).json().outcome).toBe('montant_different');
    // Un paiement réel est refusé tant qu'aucun prestataire n'est validé.
    const live = body.replace('"live":false', '"live":true').replace('evt-faux', 'evt-reel');
    expect((await send(live, sandbox.sign(live))).json().outcome).toBe('refuse_reel');
    expect(await accountsOf(u.cookie)).toEqual([]);
  });

  it('ne livre qu’une fois une notification répétée, même en parallèle', async () => {
    const u = await signUp(s.app);
    const id = await draft(u.cookie);
    const { url } = (await post(`/v1/orders/${id}/checkout`, u.cookie, checkoutBody)).json;
    const paymentId = new URL(url).pathname.split('/').at(-1)!;
    const sandbox = s.ctx.payments[0] as import('../src/payments/sandbox.js').SandboxProvider;
    const event = (eventId: string) => JSON.stringify({ id: eventId, type: 'bac.ok', kind: 'paid', live: false, paymentId, checkoutId: `bac_${paymentId}`, reference: 'ref-1', amountCents: 1300, currency: 'EUR' });
    const send = (b: string) => s.app.inject({ method: 'POST', url: '/v1/webhooks/sandbox', headers: { 'content-type': 'application/json', 'x-sandbox-signature': sandbox.sign(b) }, payload: b });
    const r = await Promise.all([...Array(4).fill(event(`dup-${id}`)), event(`autre-${id}`)].map(send));
    expect(r.map((x) => x.statusCode)).toEqual([200, 200, 200, 200, 200]);
    expect(r.filter((x) => x.json().outcome === 'paye')).toHaveLength(1);
    expect(await accountsOf(u.cookie)).toHaveLength(1);
    expect(await db.select().from(invoices).where(eq(invoices.orderId, id))).toHaveLength(1);
  });

  it('prévient l’équipe si un paiement arrive après l’annulation', async () => {
    const u = await signUp(s.app);
    const id = await draft(u.cookie);
    const { url } = (await post(`/v1/orders/${id}/checkout`, u.cookie, checkoutBody)).json;
    const paymentId = new URL(url).pathname.split('/').at(-1)!;
    await post(`/v1/orders/${id}/cancel`, u.cookie);
    const sandbox = s.ctx.payments[0] as import('../src/payments/sandbox.js').SandboxProvider;
    await sandbox.send({ type: 'bac.ok', kind: 'paid', paymentId, checkoutId: `bac_${paymentId}`, reference: 'tard', amountCents: 1300, currency: 'EUR' });
    expect(await accountsOf(u.cookie)).toEqual([]);
    const alerts = (await call(s.app, '/v1/admin/lists/alerts?status=open&limit=100', { cookie: admin.cookie })).json.rows as Array<{ message: string }>;
    expect(alerts.some((a) => a.message.includes(id))).toBe(true);
  });

  it('numérote les factures sans trou, même avec des achats en parallèle', async () => {
    const people = await Promise.all(Array.from({ length: 6 }, () => signUp(s.app)));
    await Promise.all(people.map((u) => buy(s, u.cookie)));
    const numbers = (await db.select({ n: invoices.number }).from(invoices).where(eq(invoices.kind, 'invoice'))).map((x) => Number(x.n.split('-').at(-1))).sort((a, b) => a - b);
    expect(numbers).toEqual(numbers.map((_, i) => i + 1));
    const [u] = people;
    const { orders: mine } = (await call(s.app, '/v1/orders', { cookie: u!.cookie })).json;
    const doc = await call(s.app, `/v1/invoices/${mine[0].documents[0].id}`, { cookie: u!.cookie });
    expect(doc.json.invoice).toMatchObject({ test: true, amountCents: 1300, buyer: billing });
    expect((await call(s.app, `/v1/invoices/${mine[0].documents[0].id}`, { cookie: people[1]!.cookie })).status).toBe(404);
  });

  it('rembourse après une rétractation, arrête le compte et rend un avoir', async () => {
    const u = await signUp(s.app);
    const { id, accountId } = await buy(s, u.cookie, 'deux-100000');
    await trade(s, u.cookie, accountId!, 100);
    expect((await call(s.app, '/v1/orders', { cookie: u.cookie })).json.orders[0].withdrawal).toMatchObject({ eligible: true, tradedDays: 1, amountCents: 8900 - 1113 });
    expect((await post(`/v1/orders/${id}/withdraw`, u.cookie)).json.refund).toMatchObject({ status: 'requested', amountCents: 7787 });
    expect((await post(`/v1/orders/${id}/withdraw`, u.cookie)).status).toBe(409);
    const [r] = (await call(s.app, `/v1/admin/lists/refunds?search=${encodeURIComponent(u.email)}`, { cookie: admin.cookie })).json.rows;
    expect(r).toMatchObject({ status: 'requested', amount_eur: 77.87 });
    const support = await signUp(s.app, 'support');
    expect((await post(`/v1/admin/refunds/${r.id}/review`, support.cookie, { action: 'approve' })).status).toBe(403);
    expect((await post(`/v1/admin/refunds/${r.id}/review`, admin.cookie, { action: 'approve' })).json.status).toBe('succeeded');
    expect((await post(`/v1/admin/refunds/${r.id}/review`, admin.cookie, { action: 'approve' })).status).toBe(409);
    expect((await account(s, u.cookie, accountId!)).account).toMatchObject({ status: 'closed', statusReason: 'rembourse' });
    const [o] = await db.select().from(orders).where(eq(orders.id, id));
    const [p] = await db.select().from(payments).where(eq(payments.orderId, id));
    expect([o!.status, p!.status, p!.refundedCents]).toEqual(['refunded', 'refunded', 7787]);
    expect((await db.select().from(invoices).where(eq(invoices.orderId, id))).map((x) => x.kind).sort()).toEqual(['credit_note', 'invoice']);
    // Une vente au prix normal remboursée ne redonne pas droit à l'offre de bienvenue.
    expect((await post('/v1/orders', u.cookie, { offer: 'bienvenue-50000' })).status).toBe(409);
  });

  it("empêche un administrateur de se rembourser ou de se donner un bon", async () => {
    const boss = await signUp(s.app, 'admin');
    const { id } = await buy(s, boss.cookie);
    expect((await post(`/v1/admin/orders/${id}/refund`, boss.cookie, { amountCents: 100, reason: 'pour moi' })).json.error.code).toBe('propre_demande');
    const r = await post(`/v1/admin/orders/${id}/refund`, admin.cookie, { amountCents: 100, reason: 'demandé par un collègue' });
    expect((await post(`/v1/admin/refunds/${r.json.refund.id}/review`, boss.cookie, { action: 'approve' })).status).toBe(409);
    expect((await post(`/v1/admin/users/${boss.id}/vouchers`, boss.cookie, { percentBps: 10_000, reason: 'cadeau' })).status).toBe(409);
  });

  it('garde un remboursement à relancer si le prestataire est en panne', async () => {
    const u = await signUp(s.app);
    const { id } = await buy(s, u.cookie);
    const r = await post(`/v1/admin/orders/${id}/refund`, admin.cookie, { amountCents: 1300, reason: 'geste commercial' });
    const provider = s.ctx.payments[0]!;
    const works = provider.refund;
    provider.refund = async () => Promise.reject(new Error('panne'));
    expect((await post(`/v1/admin/refunds/${r.json.refund.id}/review`, admin.cookie, { action: 'approve' })).status).toBe(502);
    provider.refund = works;
    expect((await post(`/v1/admin/refunds/${r.json.refund.id}/review`, admin.cookie, { action: 'approve' })).json.status).toBe('succeeded');
  });

  it('bloque les achats quand le client le demande, et ne raccourcit jamais ce blocage', async () => {
    const u = await signUp(s.app);
    const id = await draft(u.cookie);
    const long = (await post('/v1/profile/block-purchases', u.cookie, { days: 90 })).json.profile.purchasesBlockedUntil;
    expect((await post('/v1/profile/block-purchases', u.cookie, { days: 7 })).json.profile.purchasesBlockedUntil).toBe(long);
    expect((await post(`/v1/orders/${id}/checkout`, u.cookie, checkoutBody)).json.error.code).toBe('achats_bloques');
  });
});

describe('parrainage et bons', () => {
  it('donne 20 % à l’invité, puis 20 % au parrain après la première position, trois fois au plus', async () => {
    const sponsor = await signUp(s.app);
    const { code } = (await call(s.app, '/v1/advantages', { cookie: sponsor.cookie })).json.referral;
    const guests = await Promise.all([1, 2, 3, 4].map(() => signUp(s.app)));
    const first = await buy(s, guests[0]!.cookie, 'deux-100000', { referralCode: code });
    const [o] = await db.select().from(orders).where(eq(orders.id, first.id));
    expect(o).toMatchObject({ amountCents: 7120, listPriceCents: 8900, discount: 'parrainage', referrerId: sponsor.id });
    await grantReferralVouchers(db);
    expect((await call(s.app, '/v1/advantages', { cookie: sponsor.cookie })).json.vouchers).toEqual([]);
    await trade(s, guests[0]!.cookie, first.accountId!, 10);
    await grantReferralVouchers(db);
    await grantReferralVouchers(db);
    const adv = (await call(s.app, '/v1/advantages', { cookie: sponsor.cookie })).json;
    expect(adv.vouchers).toMatchObject([{ percentBps: 2000, reason: 'parrainage', usable: true }]);

    // Son propre code, un code inconnu, un cumul et un second achat sont refusés.
    const quote = async (cookie: string, body: object) => post(`/v1/orders/${(await post('/v1/orders', cookie, { offer: 'deux-10000' })).json.order.id}/quote`, cookie, body);
    expect((await quote(sponsor.cookie, { referralCode: code })).json.error.code).toBe('propre_code');
    expect((await quote(sponsor.cookie, { referralCode: 'ZZZZZZZZ' })).json.error.code).toBe('code_inconnu');
    expect((await quote(sponsor.cookie, { referralCode: code, voucherId: adv.vouchers[0].id })).json.error.code).toBe('non_cumulable');
    expect((await quote(guests[0]!.cookie, { referralCode: code })).json.error.code).toBe('parrainage_nouveau_client');
    expect((await quote(guests[1]!.cookie, { voucherId: adv.vouchers[0].id })).json.error.code).toBe('bon_indisponible');

    for (const g of guests.slice(1, 3)) await buy(s, g.cookie, 'deux-10000', { referralCode: code });
    expect((await quote(guests[3]!.cookie, { referralCode: code })).json.error.code).toBe('parrainage_complet');
    const used = await buy(s, sponsor.cookie, 'deux-10000', { voucherId: adv.vouchers[0].id });
    expect((await db.select().from(orders).where(eq(orders.id, used.id)))[0]).toMatchObject({ amountCents: 1040, status: 'paid' });
    expect((await quote(sponsor.cookie, { voucherId: adv.vouchers[0].id })).json.error.code).toBe('bon_indisponible');
  });

  it('livre un challenge offert sans page de paiement, une seule fois', async () => {
    const u = await signUp(s.app);
    expect((await post(`/v1/admin/users/${u.id}/vouchers`, admin.cookie, { percentBps: 10000, offerCode: 'deux-50000', reason: 'geste' })).status).toBe(201);
    const [v] = await db.select().from(vouchers).where(eq(vouchers.userId, u.id));
    const b = await buy(s, u.cookie, 'deux-50000', { voucherId: v!.id });
    expect([b.status, b.url.includes('sandbox')]).toEqual(['paid', false]);
    expect(await accountsOf(u.cookie)).toMatchObject([{ status: 'active' }]);
    const logs = await db.select().from(auditLogs).where(eq(auditLogs.action, 'admin.voucher_granted'));
    expect(logs.at(-1)).toMatchObject({ actorId: admin.id, targetId: u.id });
  });
});
