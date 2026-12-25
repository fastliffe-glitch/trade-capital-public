import { and, count, desc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import { audit } from '../audit.js';
import type { Context } from '../context.js';
import type { Executor } from '../db/client.js';
import { accountRules, alerts, invoiceCounters, invoices, offers, orders, paymentEvents, payments, refunds, simulatedAccounts as accounts, users, vouchers, type Billing } from '../db/schema.js';
import { AppError, notFound, uniqueViolation } from '../errors.js';
import { notify, sendMail } from '../mail/outbox.js';
import { usd } from '../mail/templates.js';
import { providerFor, providerNamed, type Method, type PaymentEvent } from '../payments/provider.js';
import { nextMidnight, parisDay } from '../trading/time.js';
import { liquidate } from '../trading/simulator.js';
import { createStage, endAccount, lockAccount, requireVerified, type Platform } from './accounts.js';
import { alert } from './alerts.js';

export type Order = typeof orders.$inferSelect;
export type Offer = typeof offers.$inferSelect;
export type Payment = typeof payments.$inferSelect;

export const REFERRAL = { bps: 2000, max: 3 };
const VIP_BPS = 1000;
const CHECKOUT_MINUTES = 60;
const WITHDRAWAL_DAYS = 14;
const PARIS = 'Europe/Paris';

const closed = ['cancelled', 'expired'] as const;
/** Une vente au prix normal compte, même remboursée ensuite. Les challenges offerts ne comptent pas. */
const sold = sql`${orders.kind} = 'standard' and ${orders.paidAt} is not null and ${orders.amountCents} > 0`;

export async function currentPrice(db: Executor, o: Offer): Promise<number | null> {
  if (o.priceCents === null || o.nextPriceCents === null || o.nextPriceAfter === null) return o.priceCents;
  const [n] = await db.select({ n: count() }).from(orders).where(sold);
  return n!.n >= o.nextPriceAfter ? o.nextPriceCents : o.priceCents;
}

export interface Price {
  listCents: number;
  amountCents: number;
  discount: string | null;
  referrerId: string | null;
  voucherId: string | null;
}
/** Une seule réduction à la fois : code de parrainage, bon, ou remise VIP. */
export async function priceFor(db: Executor, userId: string, o: Offer, choice: { referralCode?: string | undefined; voucherId?: string | undefined }): Promise<Price> {
  const listCents = await currentPrice(db, o);
  if (listCents === null) throw new AppError(409, 'offre_bientot', "Cette offre n'est pas encore ouverte.");
  const result = (discount: string | null, bps: number, extra: Partial<Price> = {}): Price => ({ listCents, amountCents: listCents - Math.round((listCents * bps) / 10_000), discount, referrerId: null, voucherId: null, ...extra });
  if (o.kind === 'welcome') {
    if (choice.referralCode || choice.voucherId) throw new AppError(409, 'non_cumulable', "L'offre de bienvenue ne se cumule avec aucune réduction.");
    return result(null, 0);
  }
  if (choice.referralCode && choice.voucherId) throw new AppError(409, 'non_cumulable', 'Une seule réduction est possible par commande.');
  if (choice.referralCode) {
    const [ref] = await db.select({ id: users.id }).from(users).where(and(eq(users.referralCode, choice.referralCode), eq(users.status, 'active')));
    if (!ref) throw new AppError(400, 'code_inconnu', 'Ce code de parrainage n’existe pas.');
    if (ref.id === userId) throw new AppError(400, 'propre_code', 'Vous ne pouvez pas utiliser votre propre code.');
    const [mine] = await db.select({ n: count() }).from(orders).where(and(eq(orders.userId, userId), sold));
    if (mine!.n) throw new AppError(409, 'parrainage_nouveau_client', 'Le parrainage est réservé au premier challenge au prix normal.');
    const [used] = await db.select({ n: count() }).from(orders).where(and(eq(orders.referrerId, ref.id), eq(orders.status, 'paid')));
    if (used!.n >= REFERRAL.max) throw new AppError(409, 'parrainage_complet', 'Ce code a déjà servi 3 fois.');
    return result('parrainage', REFERRAL.bps, { referrerId: ref.id });
  }
  if (choice.voucherId) {
    const [v] = await db.select().from(vouchers).where(and(eq(vouchers.id, choice.voucherId), eq(vouchers.userId, userId), isNull(vouchers.revokedAt), gt(vouchers.expiresAt, sql`now()`)));
    if (!v || v.usedOrderId) throw new AppError(409, 'bon_indisponible', 'Ce bon n’est plus valable.');
    if (v.offerCode && v.offerCode !== o.code) throw new AppError(409, 'bon_autre_offre', 'Ce bon vaut pour une autre offre.');
    return result(v.reason, v.percentBps, { voucherId: v.id });
  }
  const [u] = await db.select({ vip: users.vipLevel }).from(users).where(eq(users.id, userId));
  return u!.vip ? result('vip', VIP_BPS) : result(null, 0);
}

/** L'offre de bienvenue est réservée au premier challenge. */
export async function checkWelcome(tx: Executor, userId: string) {
  const [bought] = await tx.select({ id: orders.id }).from(orders).where(and(eq(orders.userId, userId), sql`${orders.status} in ('paid', 'refunded')`)).limit(1);
  if (bought) throw new AppError(409, 'bienvenue_indisponible', "L'offre de bienvenue est réservée au premier challenge.");
}

/** Plateformes proposées pour un challenge vendu. Le simulateur interne est refusé en production. */
export function challengePlatforms(ctx: Context): Platform[] {
  const list: Platform[] = [];
  if (ctx.tradelocker) list.push('tradelocker');
  if (ctx.config.APP_ENV !== 'production') list.push('simulateur');
  return list;
}

export const offerLabel = (o: Offer, rules: { name: string }) => `Challenge ${rules.name}, compte simulé de ${usd(o.sizeCents)}`;

export interface CheckoutBody {
  platform: Platform;
  method: Method;
  billing: Billing;
  earlyStart: boolean;
  referralCode?: string | undefined;
  voucherId?: string | undefined;
}

/** Prépare le paiement d'un brouillon et renvoie l'adresse où aller. Deux demandes identiques donnent la même page. */
export async function checkout(ctx: Context, req: FastifyRequest, userId: string, orderId: string, body: CheckoutBody): Promise<{ url: string }> {
  const { db, config } = ctx;
  const provider = providerFor(ctx.payments, body.method);
  if (!config.SALES_OPEN) throw new AppError(409, 'ventes_fermees', 'Les ventes ne sont pas ouvertes.');
  if (!challengePlatforms(ctx).includes(body.platform)) throw new AppError(400, 'plateforme_indisponible', "Cette plateforme n'est pas disponible.");
  if (config.BLOCKED_COUNTRIES.includes(body.billing.country)) throw new AppError(403, 'pays_exclu', "Le service n'est pas proposé dans ce pays.");
  const done = `${config.PUBLIC_URL}/espace.html#/paiement/${orderId}`;

  const prepared = await db.transaction(async (tx) => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
    const user = await requireVerified(tx, userId);
    if (user.purchasesBlockedUntil && user.purchasesBlockedUntil.getTime() > Date.now()) throw new AppError(403, 'achats_bloques', 'Vous avez demandé le blocage de vos achats.');
    const [row] = await tx.select({ o: orders, offer: offers, rules: accountRules }).from(orders).innerJoin(offers, eq(offers.id, orders.offerId)).innerJoin(accountRules, eq(accountRules.id, offers.rulesId)).where(and(eq(orders.id, orderId), eq(orders.userId, userId))).for('update', { of: orders });
    if (!row) throw notFound();
    const { o, offer, rules } = row;
    if (o.status !== 'draft' && o.status !== 'awaiting_payment') throw new AppError(409, 'commande_terminee', 'Cette commande ne peut plus être payée.');
    if (!offer.active) throw new AppError(409, 'offre_changee', 'Cette offre a changé. Recommencez votre commande.');
    if (offer.kind === 'welcome') await checkWelcome(tx, userId);

    // Le bon réservé par cette même commande est rendu avant de recalculer le prix.
    await tx.update(vouchers).set({ usedOrderId: null }).where(eq(vouchers.usedOrderId, o.id));
    const price = await priceFor(tx, userId, offer, body);
    if (price.voucherId) await tx.update(vouchers).set({ usedOrderId: o.id }).where(eq(vouchers.id, price.voucherId));
    const now = new Date();
    const expiresAt = new Date(now.getTime() + CHECKOUT_MINUTES * 60_000);
    const [saved] = await tx
      .update(orders)
      .set({ status: 'awaiting_payment', amountCents: price.amountCents, listPriceCents: price.listCents, discount: price.discount, referrerId: price.referrerId, platform: body.platform, billing: body.billing, termsVersion: config.TERMS_VERSION, termsAcceptedAt: now, earlyStartAt: body.earlyStart ? now : null, expiresAt, updatedAt: now })
      .where(eq(orders.id, o.id))
      .returning();
    await audit(tx, req, { action: 'order.checkout', target: ['order', o.id], metadata: { amountCents: price.amountCents, discount: price.discount, platform: body.platform } });
    if (price.amountCents === 0) {
      await fulfil(tx, ctx, saved!, { provider: 'bon', reference: price.voucherId!, test: config.APP_ENV !== 'production' });
      return { free: true as const };
    }
    if (!provider) throw new AppError(400, 'moyen_indisponible', "Ce moyen de paiement n'est pas disponible.");
    const [open] = await tx.select().from(payments).where(and(eq(payments.orderId, o.id), eq(payments.status, 'created')));
    if (open?.url && open.amountCents === price.amountCents && open.provider === provider.name && open.method === body.method && open.createdAt.getTime() > now.getTime() - 30 * 60_000) return { url: open.url };
    if (open) await tx.update(payments).set({ status: 'expired', updatedAt: now }).where(eq(payments.id, open.id));
    const [p] = await tx.insert(payments).values({ orderId: o.id, provider: provider.name, method: body.method, amountCents: price.amountCents, currency: o.currency }).returning();
    return { payment: p!, old: open, label: offerLabel(offer, rules), email: user.email, expiresAt };
  });
  if ('free' in prepared) return { url: done };
  if ('url' in prepared) return { url: prepared.url! };

  // L'appel au prestataire se fait hors de la transaction, pour ne pas bloquer la base.
  const p = prepared.payment;
  if (prepared.old?.checkoutId) await providerNamed(ctx.payments, prepared.old.provider)?.expireCheckout(prepared.old.checkoutId).catch((err: unknown) => req.log.warn({ err }, 'Ancienne page de paiement non fermée'));
  try {
    const c = await provider!.createCheckout({ paymentId: p.id, orderId, method: p.method, amountCents: p.amountCents, currency: p.currency, label: prepared.label, email: prepared.email, successUrl: done, cancelUrl: `${config.PUBLIC_URL}/espace.html#/commande/${orderId}`, expiresAt: prepared.expiresAt });
    await db.update(payments).set({ checkoutId: c.checkoutId, url: c.url, updatedAt: sql`now()` }).where(eq(payments.id, p.id));
    return { url: c.url };
  } catch (err) {
    req.log.error({ err }, 'Page de paiement impossible à créer');
    await db.update(payments).set({ status: 'failed', error: 'creation', updatedAt: sql`now()` }).where(eq(payments.id, p.id));
    throw new AppError(502, 'paiement_indisponible', 'Le prestataire de paiement ne répond pas. Réessayez dans quelques minutes.');
  }
}

async function nextInvoiceNumber(tx: Executor, series: string) {
  const [c] = await tx.insert(invoiceCounters).values({ series, last: 1 }).onConflictDoUpdate({ target: invoiceCounters.series, set: { last: sql`${invoiceCounters.last} + 1` } }).returning();
  return `${series}-${String(c!.last).padStart(6, '0')}`;
}
/** Numéros sans trou : le compteur avance dans la même transaction que le document. */
async function issue(tx: Executor, ctx: Context, order: Order, kind: 'invoice' | 'credit_note', amountCents: number, test: boolean, extra: { label: string; provider: string; reference: string; refundId?: string }) {
  const c = ctx.config;
  const year = new Date().toLocaleString('fr-FR', { timeZone: PARIS, year: 'numeric' });
  const number = await nextInvoiceNumber(tx, `${test ? 'TEST-' : ''}${kind === 'invoice' ? 'F' : 'A'}${year}`);
  await tx.insert(invoices).values({ number, kind, orderId: order.id, refundId: extra.refundId, amountCents, currency: order.currency, test, data: { seller: { name: c.SELLER_NAME, address: c.SELLER_ADDRESS, id: c.SELLER_ID, vat: c.SELLER_VAT }, buyer: order.billing!, label: extra.label, provider: extra.provider, reference: extra.reference } });
  return number;
}

/** Commande payée : facture, e-mail, puis création du compte. Tout réussit ensemble, ou rien. */
async function fulfil(tx: Executor, ctx: Context, order: Order, pay: { provider: string; reference: string; test: boolean }) {
  const [saved] = await tx.update(orders).set({ status: 'paid', paidAt: sql`now()`, paymentProvider: pay.provider, paymentReference: pay.reference, expiresAt: null, updatedAt: sql`now()` }).where(eq(orders.id, order.id)).returning();
  const [row] = await tx.select({ offer: offers, rules: accountRules, email: users.email }).from(offers).innerJoin(accountRules, eq(accountRules.id, offers.rulesId)).innerJoin(users, eq(users.id, order.userId)).where(eq(offers.id, order.offerId));
  const { offer, rules, email } = row!;
  const label = offerLabel(offer, rules);
  const invoice = await issue(tx, ctx, saved!, 'invoice', saved!.amountCents, pay.test, { label, ...pay });
  await audit(tx, null, { action: 'order.paid', target: ['order', order.id], metadata: { amountCents: saved!.amountCents, provider: pay.provider, test: pay.test, invoice } });
  await notify(tx, order.userId, 'Commande confirmée', label, '#/commandes');
  await sendMail(tx, ctx.config, { userId: order.userId, email }, 'order_confirmed', { label, amountCents: saved!.amountCents, invoice, test: pay.test }, `commande:${order.id}`);
  await createStage(tx, ctx.config, { userId: order.userId, orderId: order.id, orderKind: order.kind, rules, sizeCents: offer.sizeCents, capCents: offer.payoutCapCents, platform: order.platform as Platform, startsAt: order.earlyStartAt ? null : new Date(Date.now() + WITHDRAWAL_DAYS * 86_400_000) }, 1);
}

/** Traite une notification signée. Rejouée, elle ne change rien. Si une étape échoue, rien n'est gardé et le prestataire réessaie. */
export async function handlePaymentEvent(ctx: Context, provider: string, e: PaymentEvent): Promise<string> {
  try {
    return await ctx.db.transaction(async (tx) => {
      const [first] = await tx.insert(paymentEvents).values({ provider, eventId: e.id, type: e.type, outcome: 'en cours' }).onConflictDoNothing().returning();
      if (!first) return 'deja_traite';
      const outcome = await apply(tx, ctx, provider, e);
      await tx.update(paymentEvents).set({ outcome }).where(and(eq(paymentEvents.provider, provider), eq(paymentEvents.eventId, e.id)));
      return outcome;
    });
  } catch (err) {
    await alert(ctx.db, ctx.config, `paiement:${e.id}`, `Une notification de paiement (${e.type}) n'a pas pu être traitée.`);
    throw err;
  }
}

async function apply(tx: Executor, ctx: Context, provider: string, e: PaymentEvent): Promise<string> {
  // Verrou : un événement réel n'est jamais accepté tant qu'aucun prestataire réel n'est validé.
  if (e.live) {
    await alert(tx, ctx.config, `paiement-reel:${e.id}`, 'Une notification de paiement réel a été refusée. Vérifiez la configuration du prestataire.');
    return 'refuse_reel';
  }
  if (e.kind === 'ignored') return 'ignore';
  if (e.kind === 'refunded' || e.kind === 'refund_failed') {
    if (!e.refundId) return 'sans_remboursement';
    return finishRefund(tx, ctx, e.refundId, e.kind === 'refunded', e.reference);
  }
  if (e.kind === 'disputed') {
    await alert(tx, ctx.config, `litige:${e.reference}`, `Un client conteste le paiement ${e.reference}.`);
    return 'litige';
  }
  const [p] = e.paymentId ? await tx.select().from(payments).where(and(eq(payments.id, e.paymentId), eq(payments.provider, provider))).for('update') : [];
  if (!p) return 'paiement_inconnu';
  const [order] = await tx.select().from(orders).where(eq(orders.id, p.orderId)).for('update');

  if (e.kind === 'partial') {
    await alert(tx, ctx.config, `partiel:${p.id}`, `Le client n'a envoyé qu'une partie du montant pour la commande ${p.orderId}. Rien n'a été livré.`);
    return 'partiel';
  }
  if (e.kind !== 'paid') {
    if (p.status !== 'created') return 'sans_effet';
    await tx.update(payments).set({ status: e.kind, updatedAt: sql`now()` }).where(eq(payments.id, p.id));
    if (e.kind === 'failed') {
      await audit(tx, null, { action: 'payment.failed', success: false, target: ['order', p.orderId] });
      await notify(tx, order!.userId, 'Paiement refusé', 'Rien n’a été débité. Vous pouvez réessayer.', `#/commande/${p.orderId}`);
    }
    return e.kind;
  }
  if (p.status === 'succeeded' || p.status === 'refunded') return 'sans_effet';
  if (!e.reference || e.amountCents !== p.amountCents || e.currency !== p.currency || (p.checkoutId && e.checkoutId !== p.checkoutId)) {
    await audit(tx, null, { action: 'payment.rejected', success: false, target: ['order', p.orderId], metadata: { expected: p.amountCents, received: e.amountCents ?? null } });
    await alert(tx, ctx.config, `montant:${p.id}`, `Le paiement ${p.id} ne correspond pas à la commande. Rien n'a été livré.`);
    return 'montant_different';
  }
  await tx.update(payments).set({ status: 'succeeded', reference: e.reference, checkoutId: e.checkoutId, updatedAt: sql`now()` }).where(eq(payments.id, p.id));
  if (order!.status !== 'awaiting_payment') {
    // Payé après une annulation, une expiration ou un autre paiement : on ne livre pas, l'équipe rembourse.
    await alert(tx, ctx.config, `tardif:${p.id}`, `Un paiement est arrivé trop tard pour la commande ${p.orderId}. Il faut le rembourser depuis la page du prestataire.`);
    return 'trop_tard';
  }
  if (order!.kind === 'welcome') await checkWelcome(tx, order!.userId);
  await fulfil(tx, ctx, order!, { provider, reference: e.reference, test: true });
  return 'paye';
}

/** Le client ou le délai ferme la commande : le bon est rendu. */
export async function dropOrder(tx: Executor, id: string, status: (typeof closed)[number]) {
  await tx.update(orders).set({ status, updatedAt: sql`now()` }).where(eq(orders.id, id));
  await tx.update(vouchers).set({ usedOrderId: null }).where(eq(vouchers.usedOrderId, id));
  return tx.update(payments).set({ status: 'expired', updatedAt: sql`now()` }).where(and(eq(payments.orderId, id), eq(payments.status, 'created'))).returning({ checkoutId: payments.checkoutId, provider: payments.provider });
}

/** Fin du délai de 14 jours : minuit à Paris, reporté si le dernier jour est un samedi, un dimanche ou un jour férié. */
export function withdrawalEnd(paidAt: Date): number {
  let end = nextMidnight(paidAt.getTime());
  for (let i = 0; i < WITHDRAWAL_DAYS; i++) end = nextMidnight(end);
  while (isDayOff(parisDay(end - 1))) end = nextMidnight(end);
  return end;
}
function isDayOff(day: string): boolean {
  const d = new Date(`${day}T00:00:00Z`);
  if (d.getUTCDay() % 6 === 0 || ['01-01', '05-01', '05-08', '07-14', '08-15', '11-01', '11-11', '12-25'].includes(day.slice(5))) return true;
  // Pâques, méthode de Meeus : lundi de Pâques, Ascension et lundi de Pentecôte en dépendent.
  const y = d.getUTCFullYear();
  const [a, b, c] = [y % 19, Math.floor(y / 100), y % 100];
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const n = h + l - 7 * Math.floor((a + 11 * h + 22 * l) / 451) + 114;
  const easter = Date.UTC(y, Math.floor(n / 31) - 1, (n % 31) + 1);
  return [1, 39, 50].includes((d.getTime() - easter) / 86_400_000);
}

/**
 * Montant dû pour une rétractation : total si aucune position n'a été ouverte,
 * sinon un huitième du prix en moins par jour tradé, comme dans site/legal.html.
 */
export async function refundQuote(db: Executor, o: Order) {
  const late = !o.paidAt || Date.now() >= withdrawalEnd(o.paidAt);
  const [t] = await db.select({ days: sql<number>`count(distinct (d.day))::int` }).from(accounts).innerJoin(sql`account_days d`, sql`d.account_id = ${accounts.id} and d.opened > 0`).where(eq(accounts.orderId, o.id));
  const [rewarded] = await db.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.orderId, o.id), eq(accounts.kind, 'rewarded')));
  const days = t!.days;
  return { eligible: o.status === 'paid' && o.amountCents > 0 && !late && !rewarded, until: o.paidAt && new Date(withdrawalEnd(o.paidAt)), tradedDays: days, amountCents: rewarded ? 0 : Math.max(0, o.amountCents - Math.round((o.amountCents * days) / 8)) };
}

export async function openRefund(tx: Executor, req: FastifyRequest, o: Order, amountCents: number, reason: string, by: string) {
  const [p] = await tx.select().from(payments).where(and(eq(payments.orderId, o.id), eq(payments.status, 'succeeded')));
  if (o.status !== 'paid' || !p) throw new AppError(409, 'remboursement_impossible', 'Cette commande ne peut pas être remboursée.');
  if (amountCents < 1 || amountCents > p.amountCents - p.refundedCents) throw new AppError(400, 'montant_invalide', 'Le montant dépasse ce qui a été payé.');
  try {
    const [r] = await tx.insert(refunds).values({ orderId: o.id, paymentId: p.id, amountCents, reason, requestedBy: by }).returning();
    await audit(tx, req, { action: 'refund.requested', target: ['order', o.id], metadata: { amountCents } });
    return r!;
  } catch (e) {
    if (uniqueViolation(e) === 'refunds_one_open') throw new AppError(409, 'remboursement_en_cours', 'Un remboursement est déjà en cours pour cette commande.');
    throw e;
  }
}

/** Accepte un remboursement : les comptes s'arrêtent d'abord, puis le prestataire est appelé. */
export async function approveRefund(ctx: Context, req: FastifyRequest, id: string, by: string) {
  const { db } = ctx;
  const r = await db.transaction(async (tx) => {
    const [row] = await tx.select({ r: refunds, p: payments, buyer: orders.userId }).from(refunds).innerJoin(payments, eq(payments.id, refunds.paymentId)).innerJoin(orders, eq(orders.id, refunds.orderId)).where(eq(refunds.id, id)).for('update', { of: refunds });
    if (!row) throw notFound();
    if (row.buyer === by) throw new AppError(409, 'propre_demande', 'Vous ne pouvez pas traiter votre propre demande.');
    // « processing » est permis : c'est la reprise après une panne du prestataire, avec la même clé d'idempotence.
    if (row.r.status !== 'requested' && row.r.status !== 'processing') throw new AppError(409, 'deja_traite', 'Ce remboursement est déjà traité.');
    const provider = providerNamed(ctx.payments, row.p.provider);
    if (!provider) throw new AppError(503, 'paiement_indisponible', "Le prestataire de ce paiement n'est pas configuré.");
    await tx.update(refunds).set({ status: 'processing', reviewedBy: by, updatedAt: sql`now()` }).where(eq(refunds.id, id));
    const list = await tx.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.orderId, row.r.orderId), inArray(accounts.status, ['active', 'pending'])));
    for (const a of list) {
      const loaded = await lockAccount(tx, a.id);
      if (loaded!.a.platform === 'simulateur') await liquidate(tx, ctx, loaded!, 'rembourse');
      if (['active', 'pending'].includes(loaded!.a.status)) await endAccount(tx, ctx.config, loaded!, { closed: 'rembourse' });
    }
    await audit(tx, req, { action: 'refund.approved', target: ['order', row.r.orderId], metadata: { amountCents: row.r.amountCents } });
    return { ...row.r, reference: row.p.reference!, provider };
  });
  // La demande reste « en cours » jusqu'à ce qu'un administrateur note la référence de l'envoi.
  if (r.provider.manualRefund) return alert(db, ctx.config, `remboursement-manuel:${r.id}`, `Remboursement ${r.id} à faire depuis la page du prestataire, puis à confirmer dans l'administration.`);
  let sent;
  try {
    sent = await r.provider.refund({ refundId: r.id, reference: r.reference, amountCents: r.amountCents });
  } catch (err) {
    req.log.error({ err }, 'Remboursement non envoyé');
    await alert(db, ctx.config, `remboursement:${r.id}`, `Le remboursement ${r.id} n'est pas parti. Il faut le relancer depuis l'administration.`);
    throw new AppError(502, 'paiement_indisponible', 'Le prestataire ne répond pas. Relancez ce remboursement plus tard.');
  }
  await db.update(refunds).set({ providerReference: sent.reference, updatedAt: sql`now()` }).where(eq(refunds.id, r.id));
  if (sent.done) await db.transaction((tx) => finishRefund(tx, ctx, r.id, true, sent.reference));
}

/** Confirme un remboursement fait à la main chez un prestataire qui n'a pas de fonction de remboursement. */
export async function confirmRefund(ctx: Context, req: FastifyRequest, id: string, by: string, reference: string) {
  await ctx.db.transaction(async (tx) => {
    const [row] = await tx.select({ status: refunds.status, provider: payments.provider, buyer: orders.userId, orderId: orders.id }).from(refunds).innerJoin(payments, eq(payments.id, refunds.paymentId)).innerJoin(orders, eq(orders.id, refunds.orderId)).where(eq(refunds.id, id)).for('update', { of: refunds });
    if (!row) throw notFound();
    if (row.buyer === by) throw new AppError(409, 'propre_demande', 'Vous ne pouvez pas traiter votre propre demande.');
    if (row.status !== 'processing' || !providerNamed(ctx.payments, row.provider)?.manualRefund) throw new AppError(409, 'etape_invalide', 'Ce remboursement ne se confirme pas à la main.');
    await audit(tx, req, { action: 'refund.confirmed', target: ['order', row.orderId], metadata: { reference } });
    await finishRefund(tx, ctx, id, true, reference);
    await tx.update(alerts).set({ resolvedAt: sql`now()` }).where(and(eq(alerts.key, `remboursement-manuel:${id}`), isNull(alerts.resolvedAt)));
  });
}

export async function finishRefund(tx: Executor, ctx: Context, id: string, success: boolean, reference?: string): Promise<string> {
  const [r] = await tx.select().from(refunds).where(eq(refunds.id, id)).for('update');
  if (!r || r.status !== 'processing') return 'sans_effet';
  await tx.update(refunds).set({ status: success ? 'succeeded' : 'failed', providerReference: reference, updatedAt: sql`now()` }).where(eq(refunds.id, id));
  if (!success) {
    await audit(tx, null, { action: 'refund.failed', success: false, target: ['order', r.orderId] });
    await alert(tx, ctx.config, `remboursement-echec:${id}`, `Le prestataire a refusé le remboursement ${id}.`);
    return 'remboursement_refuse';
  }
  const [p] = await tx.update(payments).set({ refundedCents: sql`${payments.refundedCents} + ${r.amountCents}`, status: 'refunded', updatedAt: sql`now()` }).where(eq(payments.id, r.paymentId!)).returning();
  const [o] = await tx.update(orders).set({ status: 'refunded', updatedAt: sql`now()` }).where(eq(orders.id, r.orderId)).returning();
  await tx.update(vouchers).set({ revokedAt: sql`now()` }).where(and(eq(vouchers.sourceKey, `parrainage:${r.orderId}`), isNull(vouchers.usedOrderId), isNull(vouchers.revokedAt)));
  const test = !p!.live;
  await issue(tx, ctx, o!, 'credit_note', r.amountCents, test, { label: 'Remboursement', provider: p!.provider, reference: reference ?? p!.reference!, refundId: r.id });
  await audit(tx, null, { action: 'refund.succeeded', target: ['order', r.orderId], metadata: { amountCents: r.amountCents } });
  const [u] = await tx.select({ email: users.email }).from(users).where(eq(users.id, o!.userId));
  await notify(tx, o!.userId, 'Remboursement effectué', 'Le document est dans vos commandes.', '#/commandes');
  await sendMail(tx, ctx.config, { userId: o!.userId, email: u!.email }, 'refund', { amountCents: r.amountCents, result: 'effectué', test }, `remboursement:${r.id}`);
  return 'rembourse';
}

/** Un invité a payé et ouvert sa première position : le parrain gagne son bon, une seule fois. */
export async function grantReferralVouchers(db: Executor) {
  const rows = await db.selectDistinct({ id: orders.id, referrerId: orders.referrerId }).from(orders).innerJoin(accounts, eq(accounts.orderId, orders.id)).leftJoin(vouchers, eq(vouchers.sourceKey, sql`'parrainage:' || ${orders.id}::text`)).where(and(eq(orders.status, 'paid'), sql`${orders.referrerId} is not null and ${accounts.firstTradeAt} is not null`, isNull(vouchers.id)));
  for (const r of rows) await grantVoucher(db, r.referrerId!, { reason: 'parrainage', percentBps: REFERRAL.bps, sourceKey: `parrainage:${r.id}` });
  return rows.length;
}
export async function grantVoucher(db: Executor, userId: string, v: { reason: string; percentBps: number; sourceKey: string; offerCode?: string | null }) {
  const [created] = await db.insert(vouchers).values({ userId, ...v, expiresAt: sql`now() + interval '12 months'` }).onConflictDoNothing({ target: vouchers.sourceKey }).returning();
  if (created) await notify(db, userId, 'Vous avez gagné un bon', v.percentBps === 10_000 ? 'Un challenge offert vous attend.' : `Une réduction de ${v.percentBps / 100} % vous attend.`, '#/avantages');
  return created;
}

export const latestPayments = (db: Executor, orderIds: string[]) => (orderIds.length ? db.select().from(payments).where(inArray(payments.orderId, orderIds)).orderBy(desc(payments.createdAt)) : Promise.resolve([] as Payment[]));
