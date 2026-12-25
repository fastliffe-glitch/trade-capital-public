import { and, asc, count, desc, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../audit.js';
import type { Context } from '../context.js';
import { contestEntries, contests, notifications, orders, payoutRequests, simulatedAccounts, ticketMessages, tickets, users, vouchers } from '../db/schema.js';
import { AppError, notFound, parse, uniqueViolation } from '../errors.js';
import { me, type Guard } from '../security/guard.js';
import { lockAccount, openPositions } from '../services/accounts.js';
import { joinContest, ranking } from '../services/contests.js';
import { REFERRAL } from '../services/orders.js';
import { payoutQuote, requestPayout } from '../services/payouts.js';
import { idParam } from './accounts.js';

const profileBody = z.strictObject({
  displayName: z.string().trim().min(2, 'Au moins 2 caractères').max(60).regex(/^[\p{L}\p{M}\p{N} .'’_-]+$/u, 'Caractère non accepté').optional(),
  country: z.string().regex(/^[A-Z]{2}$/, 'Code pays à 2 lettres attendu').nullable().optional(),
  marketing: z.boolean().optional(),
});
const blockBody = z.strictObject({ days: z.union([z.literal(7), z.literal(30), z.literal(90), z.literal(365)], 'Choisissez 7, 30, 90 ou 365 jours') });
const message = z.string().trim().min(2, 'Message trop court').max(4000);
const ticketBody = z.strictObject({ subject: z.string().trim().min(3, 'Au moins 3 caractères').max(120), message });
const replyBody = z.strictObject({ message });
const joinBody = z.strictObject({ alias: z.string().trim().min(3, 'Au moins 3 caractères').max(20).regex(/^[\p{L}\p{N}_-]+$/u, 'Lettres, chiffres et tirets seulement') });
const payoutBody = z.strictObject({ accountId: z.uuid() });
export const memberBodies = { profileBody, blockBody, ticketBody, replyBody, joinBody, payoutBody };

export function memberRoutes(app: FastifyInstance, ctx: Context, guard: Guard) {
  const { db } = ctx;
  const mine = { preHandler: guard.signedIn };

  /* Profil */
  const profile = async (id: string) => {
    const [u] = await db.select().from(users).where(eq(users.id, id));
    return { email: u!.email, displayName: u!.displayName, country: u!.country, emailVerified: u!.emailVerifiedAt !== null, twoFactor: u!.totpEnabledAt !== null, identityStatus: u!.identityStatus, marketing: u!.marketingConsentAt !== null, vipLevel: u!.vipLevel, vipSince: u!.vipSince, purchasesBlockedUntil: u!.purchasesBlockedUntil, createdAt: u!.createdAt };
  };
  app.get('/v1/profile', mine, async (req) => ({ profile: await profile(me(req).id) }));
  app.patch('/v1/profile', mine, async (req) => {
    const { marketing, ...body } = parse(profileBody, req.body);
    await db.update(users).set({ ...body, ...(marketing !== undefined && { marketingConsentAt: marketing ? sql`coalesce(${users.marketingConsentAt}, now())` : null }), updatedAt: sql`now()` }).where(eq(users.id, me(req).id));
    await audit(db, req, { action: 'profile.updated' });
    return { profile: await profile(me(req).id) };
  });
  // Protection contre les achats répétés : un blocage peut être allongé, jamais raccourci.
  app.post('/v1/profile/block-purchases', mine, async (req) => {
    const { days } = parse(blockBody, req.body);
    await db.update(users).set({ purchasesBlockedUntil: sql`greatest(coalesce(${users.purchasesBlockedUntil}, now()), now() + make_interval(days => ${days}))` }).where(eq(users.id, me(req).id));
    await audit(db, req, { action: 'profile.purchases_blocked', metadata: { days } });
    return { profile: await profile(me(req).id) };
  });

  /* Notifications */
  app.get('/v1/notifications', mine, async (req) => {
    const own = eq(notifications.userId, me(req).id);
    const [list, unread] = [await db.select({ id: notifications.id, title: notifications.title, body: notifications.body, link: notifications.link, readAt: notifications.readAt, createdAt: notifications.createdAt }).from(notifications).where(own).orderBy(desc(notifications.createdAt)).limit(50), await db.select({ n: count() }).from(notifications).where(and(own, isNull(notifications.readAt)))];
    return { notifications: list, unread: unread[0]!.n };
  });
  app.post('/v1/notifications/read', mine, async (req, reply) => {
    await db.update(notifications).set({ readAt: sql`now()` }).where(and(eq(notifications.userId, me(req).id), isNull(notifications.readAt)));
    return reply.status(204).send();
  });

  /* Versements */
  app.get('/v1/payouts', mine, async (req) => {
    const u = me(req);
    const rows = await db.select().from(payoutRequests).where(eq(payoutRequests.userId, u.id)).orderBy(desc(payoutRequests.createdAt)).limit(100);
    const rewarded = await db.select({ id: simulatedAccounts.id }).from(simulatedAccounts).where(and(eq(simulatedAccounts.userId, u.id), eq(simulatedAccounts.kind, 'rewarded'), eq(simulatedAccounts.status, 'active')));
    const [person] = await db.select({ identity: users.identityStatus, method: users.payoutMethod }).from(users).where(eq(users.id, u.id));
    const quotes = [];
    for (const { id } of rewarded)
      quotes.push(await db.transaction(async (tx) => {
        const loaded = (await lockAccount(tx, id, u.id))!;
        const q = payoutQuote(loaded, (await openPositions(tx, id)).length, person!);
        return { accountId: id, gain: q.gainCents / 100, amount: q.amountCents / 100, availableFrom: q.availableFrom, blocker: q.blocker, remainingCap: (loaded.a.payoutCapCents - loaded.a.paidOutCents) / 100 };
      }));
    return { payouts: rows.map((p) => ({ id: p.id, accountId: p.accountId, gain: p.gainCents / 100, amount: p.amountCents / 100, status: p.status, note: p.note, createdAt: p.createdAt, updatedAt: p.updatedAt })), available: quotes };
  });
  app.post('/v1/payouts', mine, async (req, reply) => {
    const { accountId } = parse(payoutBody, req.body);
    const p = await db.transaction((tx) => requestPayout(tx, ctx, req, me(req).id, accountId));
    return reply.status(201).send({ payout: { id: p.id, amount: p.amountCents / 100, status: p.status } });
  });

  /* Parrainage, bons et VIP */
  app.get('/v1/advantages', mine, async (req) => {
    const id = me(req).id;
    const [u] = await db.select({ code: users.referralCode, vip: users.vipLevel, since: users.vipSince }).from(users).where(eq(users.id, id));
    const [n] = await db.select({ n: count() }).from(orders).where(and(eq(orders.referrerId, id), eq(orders.status, 'paid')));
    const list = await db.select({ id: vouchers.id, reason: vouchers.reason, percentBps: vouchers.percentBps, offerCode: vouchers.offerCode, usedOrderId: vouchers.usedOrderId, expiresAt: vouchers.expiresAt }).from(vouchers).where(and(eq(vouchers.userId, id), isNull(vouchers.revokedAt))).orderBy(desc(vouchers.createdAt)).limit(50);
    return { referral: { code: u!.code, used: n!.n, max: REFERRAL.max }, vip: { level: u!.vip, since: u!.since }, vouchers: list.map(({ usedOrderId, ...v }) => ({ ...v, usable: !usedOrderId && v.expiresAt.getTime() > Date.now() })) };
  });

  /* Concours */
  app.get('/v1/contests', async () => ({ open: ctx.config.CONTEST_OPEN, contests: await db.select({ id: contests.id, name: contests.name, startsAt: contests.startsAt, endsAt: contests.endsAt, places: contests.places, status: contests.status, taken: sql<number>`(select count(*)::int from ${contestEntries} e where e.contest_id = ${contests.id})` }).from(contests).orderBy(desc(contests.startsAt)).limit(12) }));
  // Public : seulement le pseudo choisi et le résultat.
  app.get('/v1/contests/:id/ranking', async (req) => {
    const { id } = parse(idParam, req.params);
    const rows = await ranking(db, id);
    return { ranking: rows.slice(0, 100).map((r, i) => ({ rank: r.eligible ? i + 1 : null, alias: r.alias, gainBps: r.gainBps, eligible: r.eligible })) };
  });
  app.post('/v1/contests/:id/join', mine, async (req, reply) => {
    const { id } = parse(idParam, req.params);
    const { alias } = parse(joinBody, req.body);
    try {
      const a = await db.transaction(async (tx) => {
        const created = await joinContest(tx, ctx, me(req).id, id, alias);
        await audit(tx, req, { action: 'contest.joined', target: ['contest', id] });
        return created;
      });
      return await reply.status(201).send({ accountId: a.id });
    } catch (e) {
      if (uniqueViolation(e) === 'contest_alias_key') throw new AppError(409, 'pseudo_pris', 'Ce pseudo est déjà pris.');
      throw e;
    }
  });

  /* Support */
  app.get('/v1/tickets', mine, async (req) => ({ tickets: await db.select({ id: tickets.id, subject: tickets.subject, status: tickets.status, createdAt: tickets.createdAt, updatedAt: tickets.updatedAt }).from(tickets).where(eq(tickets.userId, me(req).id)).orderBy(desc(tickets.updatedAt)).limit(50) }));
  app.post('/v1/tickets', { ...mine, config: { rateLimit: { max: 10, timeWindow: '1 hour' } } }, async (req, reply) => {
    const body = parse(ticketBody, req.body);
    const id = await db.transaction(async (tx) => {
      const [t] = await tx.insert(tickets).values({ userId: me(req).id, subject: body.subject }).returning({ id: tickets.id });
      await tx.insert(ticketMessages).values({ ticketId: t!.id, authorId: me(req).id, fromStaff: false, body: body.message });
      await audit(tx, req, { action: 'ticket.opened', target: ['ticket', t!.id] });
      return t!.id;
    });
    return reply.status(201).send({ id });
  });
  const own = async (id: string, userId: string) => {
    const [t] = await db.select().from(tickets).where(and(eq(tickets.id, id), eq(tickets.userId, userId)));
    if (!t) throw notFound();
    return t;
  };
  app.get('/v1/tickets/:id', mine, async (req) => {
    const { id } = parse(idParam, req.params);
    const t = await own(id, me(req).id);
    return { ticket: { id, subject: t.subject, status: t.status }, messages: await db.select({ id: ticketMessages.id, fromStaff: ticketMessages.fromStaff, body: ticketMessages.body, createdAt: ticketMessages.createdAt }).from(ticketMessages).where(eq(ticketMessages.ticketId, id)).orderBy(asc(ticketMessages.createdAt)) };
  });
  app.post('/v1/tickets/:id/messages', { ...mine, config: { rateLimit: { max: 30, timeWindow: '1 hour' } } }, async (req, reply) => {
    const { id } = parse(idParam, req.params);
    const body = parse(replyBody, req.body);
    const t = await own(id, me(req).id);
    if (t.status === 'closed') throw new AppError(409, 'ticket_ferme', 'Cette conversation est fermée. Ouvrez-en une nouvelle.');
    await db.transaction(async (tx) => {
      await tx.insert(ticketMessages).values({ ticketId: id, authorId: me(req).id, fromStaff: false, body: body.message });
      await tx.update(tickets).set({ status: 'open', updatedAt: sql`now()` }).where(eq(tickets.id, id));
    });
    return reply.status(201).send({ id });
  });
}
