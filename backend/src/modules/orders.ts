import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../audit.js';
import type { Context } from '../context.js';
import { accountRules, invoices, offers, orders, refunds, simulatedAccounts, users } from '../db/schema.js';
import { AppError, notFound, parse, uniqueViolation } from '../errors.js';
import { sendMail } from '../mail/outbox.js';
import { methods, providerFor, providerNamed } from '../payments/provider.js';
import { me, type Guard } from '../security/guard.js';
import { requireVerified } from '../services/accounts.js';
import { challengePlatforms, checkout, checkWelcome, dropOrder, latestPayments, offerLabel, openRefund, priceFor, refundQuote } from '../services/orders.js';
import { idParam } from './accounts.js';

const createBody = z.strictObject({ offer: z.string().regex(/^[a-z0-9-]{3,40}$/, 'Offre inconnue') });
const text = (max: number) => z.string().trim().min(1, 'Champ obligatoire').max(max).regex(/^[^<>\p{Cc}]+$/u, 'Caractère non accepté');
const discount = { referralCode: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{8}$/, 'Un code contient 8 lettres ou chiffres').optional(), voucherId: z.uuid().optional() };
const quoteBody = z.strictObject(discount);
const checkoutBody = z.strictObject({
  ...discount,
  method: z.enum(methods, 'Moyen de paiement inconnu'),
  platform: z.enum(['simulateur', 'tradelocker'], 'Plateforme inconnue'),
  billing: z.strictObject({ firstName: text(60), lastName: text(60), address: text(200), postalCode: text(20), city: text(80), country: z.string().regex(/^[A-Z]{2}$/, 'Code pays à 2 lettres attendu') }),
  acceptTerms: z.literal(true, 'Acceptez les conditions pour continuer'),
  understandSimulated: z.literal(true, 'Confirmez avoir compris que le compte est simulé'),
  /** Facultatif : sans cette demande, le compte s'ouvre après les 14 jours de rétractation. */
  earlyStart: z.boolean(),
});
export const orderBodies = { createBody, quoteBody, checkoutBody };

export function orderRoutes(app: FastifyInstance, ctx: Context, guard: Guard) {
  const { db } = ctx;
  const mine = { preHandler: guard.signedIn };
  const publicOrder = (o: typeof orders.$inferSelect, offer: string, label: string) => ({
    id: o.id,
    offer,
    label,
    kind: o.kind,
    status: o.status,
    listCents: o.listPriceCents ?? o.amountCents,
    amountCents: o.amountCents,
    discount: o.discount,
    currency: o.currency,
    platform: o.platform,
    paymentAvailable: ctx.config.SALES_OPEN && ctx.payments.length > 0,
    /** Vrai tant qu'aucun prestataire réel n'est validé : aucun argent ne bouge. */
    testPayment: true,
    paidAt: o.paidAt,
    createdAt: o.createdAt,
  });

  app.post('/v1/orders', mine, async (req, reply) => {
    const body = parse(createBody, req.body);
    const userId = me(req).id;
    try {
      const order = await db.transaction(async (tx) => {
        await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
        const user = await requireVerified(tx, userId);
        const [row] = await tx.select({ offer: offers, rules: accountRules }).from(offers).innerJoin(accountRules, eq(accountRules.id, offers.rulesId)).where(and(eq(offers.code, body.offer), eq(offers.active, true)));
        if (!row) throw new AppError(400, 'offre_inconnue', "Cette offre n'existe pas.");
        const { offer, rules } = row;
        if (offer.kind === 'welcome') await checkWelcome(tx, userId);
        // Le prix vient de la base, jamais du navigateur.
        const price = await priceFor(tx, user.id, offer, {});
        const [created] = await tx.insert(orders).values({ userId, offerId: offer.id, kind: offer.kind, amountCents: price.amountCents, listPriceCents: price.listCents, discount: price.discount, currency: offer.currency }).returning();
        await audit(tx, req, { action: 'order.drafted', target: ['order', created!.id], metadata: { offer: offer.code, amountCents: price.amountCents } });
        return publicOrder(created!, offer.code, offerLabel(offer, rules));
      });
      return await reply.status(201).send({ order });
    } catch (e) {
      if (uniqueViolation(e) === 'orders_welcome_once') throw new AppError(409, 'bienvenue_deja_prise', "Vous avez déjà une commande avec l'offre de bienvenue.");
      throw e;
    }
  });

  app.get('/v1/orders', mine, async (req) => {
    const rows = await db.select({ o: orders, offer: offers, rules: accountRules }).from(orders).innerJoin(offers, eq(offers.id, orders.offerId)).innerJoin(accountRules, eq(accountRules.id, offers.rulesId)).where(eq(orders.userId, me(req).id)).orderBy(desc(orders.createdAt)).limit(100);
    const ids = rows.map((r) => r.o.id);
    const [bills, asked] = ids.length ? [await db.select({ id: invoices.id, number: invoices.number, kind: invoices.kind, orderId: invoices.orderId }).from(invoices).where(inArray(invoices.orderId, ids)), await db.select().from(refunds).where(inArray(refunds.orderId, ids))] : [[], []];
    return {
      orders: await Promise.all(
        rows.map(async (r) => ({
          ...publicOrder(r.o, r.offer.code, offerLabel(r.offer, r.rules)),
          documents: bills.filter((b) => b.orderId === r.o.id).map(({ orderId: _, ...b }) => b),
          refund: asked.filter((x) => x.orderId === r.o.id).map((x) => ({ status: x.status, amountCents: x.amountCents }))[0] ?? null,
          withdrawal: r.o.status === 'paid' ? await refundQuote(db, r.o) : null,
        })),
      ),
    };
  });

  app.get('/v1/orders/:id', mine, async (req) => {
    const { id } = parse(idParam, req.params);
    const [r] = await db.select({ o: orders, offer: offers, rules: accountRules }).from(orders).innerJoin(offers, eq(offers.id, orders.offerId)).innerJoin(accountRules, eq(accountRules.id, offers.rulesId)).where(and(eq(orders.id, id), eq(orders.userId, me(req).id)));
    if (!r) throw notFound();
    const [payment] = await latestPayments(db, [id]);
    const [account] = await db.select({ id: simulatedAccounts.id }).from(simulatedAccounts).where(eq(simulatedAccounts.orderId, id)).orderBy(desc(simulatedAccounts.createdAt)).limit(1);
    return { order: publicOrder(r.o, r.offer.code, offerLabel(r.offer, r.rules)), billing: r.o.billing, payment: payment ? { status: payment.status, method: payment.method } : null, accountId: account?.id ?? null, platforms: challengePlatforms(ctx), methods: methods.filter((m) => providerFor(ctx.payments, m)), identityRequired: r.o.kind === 'welcome' };
  });

  // Montre le prix avec une réduction, sans rien réserver.
  app.post('/v1/orders/:id/quote', mine, async (req) => {
    const { id } = parse(idParam, req.params);
    const body = parse(quoteBody, req.body);
    const [r] = await db.select({ offer: offers }).from(orders).innerJoin(offers, eq(offers.id, orders.offerId)).where(and(eq(orders.id, id), eq(orders.userId, me(req).id)));
    if (!r) throw notFound();
    const p = await priceFor(db, me(req).id, r.offer, body);
    return { listCents: p.listCents, amountCents: p.amountCents, discount: p.discount };
  });

  app.post('/v1/orders/:id/checkout', mine, async (req) => {
    const { id } = parse(idParam, req.params);
    const { acceptTerms: _, understandSimulated: __, ...body } = parse(checkoutBody, req.body);
    return checkout(ctx, req, me(req).id, id, body);
  });

  app.post('/v1/orders/:id/cancel', mine, async (req, reply) => {
    const { id } = parse(idParam, req.params);
    const open = await db.transaction(async (tx) => {
      const [o] = await tx.select({ id: orders.id }).from(orders).where(and(eq(orders.id, id), eq(orders.userId, me(req).id), sql`${orders.status} in ('draft', 'awaiting_payment')`)).for('update');
      if (!o) throw notFound();
      const list = await dropOrder(tx, id, 'cancelled');
      await audit(tx, req, { action: 'order.cancelled', target: ['order', id] });
      return list;
    });
    for (const p of open) if (p.checkoutId) await providerNamed(ctx.payments, p.provider)?.expireCheckout(p.checkoutId).catch((err: unknown) => req.log.warn({ err }, 'Page de paiement non fermée'));
    return reply.status(204).send();
  });

  // « Renoncer au contrat ici » : rétractation dans les 14 jours, sans donner de raison.
  app.post('/v1/orders/:id/withdraw', mine, async (req, reply) => {
    const { id } = parse(idParam, req.params);
    const u = me(req);
    const refund = await db.transaction(async (tx) => {
      const [o] = await tx.select().from(orders).where(and(eq(orders.id, id), eq(orders.userId, u.id))).for('update');
      if (!o) throw notFound();
      const q = await refundQuote(tx, o);
      if (!q.eligible) throw new AppError(409, 'retractation_impossible', 'Le délai de 14 jours est passé, ou cette commande n’ouvre pas droit à un remboursement. Écrivez au support si vous pensez que c’est une erreur.');
      if (!q.amountCents) throw new AppError(409, 'retractation_impossible', 'Le service a été entièrement utilisé : il ne reste rien à rembourser.');
      const r = await openRefund(tx, req, o, q.amountCents, 'retractation', u.id);
      await sendMail(tx, ctx.config, { userId: u.id, email: u.email }, 'refund_request', { order: id.slice(0, 8), at: new Date().toLocaleString('fr-FR', { timeZone: 'Europe/Paris' }), amountCents: q.amountCents });
      return r;
    });
    return reply.status(201).send({ refund: { status: refund.status, amountCents: refund.amountCents } });
  });

  app.get('/v1/invoices/:id', mine, async (req) => {
    const { id } = parse(idParam, req.params);
    const [r] = await db.select({ i: invoices }).from(invoices).innerJoin(orders, eq(orders.id, invoices.orderId)).where(and(eq(invoices.id, id), eq(orders.userId, me(req).id)));
    if (!r) throw notFound();
    const { number, kind, amountCents, currency, test, data, issuedAt } = r.i;
    return { invoice: { number, kind, amountCents, currency, test, ...data, issuedAt } };
  });
}
