import { and, asc, desc, eq, lt, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { PERMISSIONS } from '../agents/runtime.js';
import { audit } from '../audit.js';
import type { Context } from '../context.js';
import { accountEvents, accountRules, agentActions, agents, alerts, auditLogs, contests, jobRuns, offers, orders, payoutRequests, refunds, settings, simulatedAccounts, ticketMessages, tickets, users } from '../db/schema.js';
import { AppError, notFound, parse } from '../errors.js';
import { notify, sendMail } from '../mail/outbox.js';
import { me, type Guard } from '../security/guard.js';
import { revokeAll, type Role } from '../security/sessions.js';
import { advance, endAccount, lockAccount, openPositions } from '../services/accounts.js';
import { awardContest } from '../services/contests.js';
import { adminOnly, list, listNames, stats, toCsv } from '../services/lists.js';
import { approveRefund, confirmRefund, grantVoucher, openRefund } from '../services/orders.js';
import { readMethod } from '../services/payout-method.js';
import { reviewPayout } from '../services/payouts.js';
import { liquidate, settle } from '../trading/simulator.js';
import { accountView, idParam, publicAccount } from './accounts.js';

const page = { limit: z.coerce.number().int().min(1).max(100).default(50), offset: z.coerce.number().int().min(0).max(100_000).default(0) };
const usersQuery = z.strictObject({ ...page, role: z.enum(['trader', 'support', 'admin']).optional(), search: z.string().trim().min(2).max(100).optional() });
const accountsQuery = z.strictObject({ ...page, userId: z.uuid().optional() });
const auditQuery = z.strictObject({ limit: page.limit, before: z.coerce.number().int().positive().optional(), action: z.string().regex(/^[a-z0-9._]{3,50}$/).optional() });
const listParam = z.strictObject({ name: z.enum(listNames, 'Liste inconnue') });
const listQuery = z.strictObject({ ...page, status: z.string().regex(/^[a-z_]{2,30}$/).optional(), search: z.string().trim().min(2).max(100).optional() });
const note = z.string().trim().min(3, 'Expliquez en quelques mots').max(500);

const roleBody = z.strictObject({ role: z.enum(['trader', 'support', 'admin'], 'Rôle inconnu') });
const statusBody = z.strictObject({ status: z.enum(['active', 'suspended'], 'Statut inconnu') });
const identityBody = z.strictObject({ status: z.enum(['pending', 'verified', 'rejected'], 'Statut inconnu') });
const linkBody = z.strictObject({ platformAccountId: z.string().regex(/^[A-Za-z0-9#_-]{1,40}$/, 'Identifiant invalide'), accNum: z.int().min(0).max(1000), server: z.string().trim().max(60).default('') });
const closeBody = z.strictObject({ note });
const payoutBody = z.discriminatedUnion('action', [z.strictObject({ action: z.literal('approve') }), z.strictObject({ action: z.literal('reject'), note }), z.strictObject({ action: z.literal('pay'), reference: z.string().trim().min(3, 'Référence du virement obligatoire').max(100) })], 'Action inconnue');
const refundBody = z.strictObject({ amountCents: z.int().positive(), reason: note });
const refundReviewBody = z.discriminatedUnion('action', [z.strictObject({ action: z.literal('approve') }), z.strictObject({ action: z.literal('reject') }), z.strictObject({ action: z.literal('confirm'), reference: z.string().trim().min(3, 'Référence obligatoire').max(120) })], 'Action inconnue');
const contestBody = z.strictObject({ name: z.string().trim().min(3).max(80), startsAt: z.iso.datetime(), endsAt: z.iso.datetime(), places: z.int().min(1).max(10_000) }).refine((c) => c.endsAt > c.startsAt && Date.parse(c.endsAt) > Date.now(), 'La fin doit être après le début, et dans le futur');
const voucherBody = z.strictObject({ percentBps: z.int().min(100).max(10_000), offerCode: z.string().regex(/^[a-z0-9-]{3,40}$/).optional(), reason: z.string().trim().min(3).max(60) });
const replyBody = z.strictObject({ message: z.string().trim().min(2, 'Message trop court').max(4000) });
const agentParam = z.strictObject({ key: z.string().regex(/^[a-z]{2,30}$/) });
const agentBody = z.strictObject({ enabled: z.boolean().optional(), monthlyBudgetCents: z.int().min(0).max(100_000).optional() });
const stopBody = z.strictObject({ stopped: z.boolean() });
const reviewBody = z.strictObject({ approve: z.boolean() });
export const adminBodies = { roleBody, statusBody, identityBody, linkBody, closeBody, payoutBody, refundBody, refundReviewBody, contestBody, voucherBody, replyBody, agentBody, stopBody, reviewBody };

const columns = { id: users.id, email: users.email, displayName: users.displayName, role: users.role, status: users.status, createdAt: users.createdAt };

export function adminRoutes(app: FastifyInstance, ctx: Context, guard: Guard) {
  const { db, config } = ctx;
  const team = guard.staff('admin', 'support');
  const admin = guard.staff('admin');

  /* Vue d'ensemble, listes et export */
  app.get('/v1/admin/stats', team, async () => ({ stats: await stats(db), simulatedOnly: true, salesOpen: config.SALES_OPEN, paymentProvider: config.PAYMENT_PROVIDER, environment: config.APP_ENV }));

  const readList = async (req: FastifyRequest, max?: number) => {
    const { name } = parse(listParam, req.params);
    const q = parse(listQuery, req.query);
    if (adminOnly.has(name) && me(req).role !== 'admin') {
      await audit(db, req, { action: 'admin.access_denied', success: false, metadata: { route: `liste ${name}` } });
      throw new AppError(403, 'acces_refuse', 'Réservé aux administrateurs.');
    }
    const rows = await list(db, name, max ? { ...q, limit: max, offset: 0 } : q);
    await audit(db, req, { action: max ? 'admin.exported' : 'admin.data_viewed', metadata: { list: name, count: rows.length } });
    return { name, rows };
  };
  app.get('/v1/admin/lists/:name', team, async (req) => ({ rows: (await readList(req)).rows }));
  // Un export sort des données personnelles : réservé aux administrateurs et toujours journalisé.
  app.get('/v1/admin/export/:name', { ...admin, config: { rateLimit: { max: 20, timeWindow: '1 hour' } } }, async (req, reply) => {
    const { name, rows } = await readList(req, 50_000);
    // Le BOM permet à Excel de lire les accents.
    return reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="trade-capital-${name}-${new Date().toISOString().slice(0, 10)}.csv"`).send('\ufeff' + toCsv(rows));
  });

  /* Clients */
  app.get('/v1/admin/users', team, async (req) => {
    const q = parse(usersQuery, req.query);
    const text = q.search?.replace(/[\\%_]/g, '\\$&').toLowerCase();
    const rows = await db
      .select(columns)
      .from(users)
      .where(and(q.role && eq(users.role, q.role), text ? sql`(lower(${users.email}) like ${'%' + text + '%'} or lower(${users.displayName}) like ${'%' + text + '%'})` : undefined))
      .orderBy(desc(users.createdAt), desc(users.id))
      .limit(q.limit)
      .offset(q.offset);
    await audit(db, req, { action: 'admin.users_viewed', metadata: { count: rows.length } });
    return { users: rows };
  });
  app.get('/v1/admin/users/:id', team, async (req) => {
    const { id } = parse(idParam, req.params);
    const [u] = await db.select({ ...columns, country: users.country, identityStatus: users.identityStatus, vipLevel: users.vipLevel, emailVerifiedAt: users.emailVerifiedAt, twoFactorAt: users.totpEnabledAt, purchasesBlockedUntil: users.purchasesBlockedUntil }).from(users).where(eq(users.id, id));
    if (!u) throw notFound();
    const list = await db.select({ a: simulatedAccounts, r: accountRules }).from(simulatedAccounts).innerJoin(accountRules, eq(accountRules.id, simulatedAccounts.rulesId)).where(eq(simulatedAccounts.userId, id)).orderBy(desc(simulatedAccounts.createdAt)).limit(50);
    const bought = await db.select({ id: orders.id, offer: offers.code, status: orders.status, amountCents: orders.amountCents, billing: orders.billing, createdAt: orders.createdAt }).from(orders).innerJoin(offers, eq(offers.id, orders.offerId)).where(eq(orders.userId, id)).orderBy(desc(orders.createdAt)).limit(50);
    await audit(db, req, { action: 'admin.data_viewed', target: ['user', id] });
    return { user: u, accounts: list.map((x) => publicAccount(x.a, x.r)), orders: bought };
  });

  const change = async (req: FastifyRequest, set: { role: Role } | { status: 'active' | 'suspended' }) => {
    const { id } = parse(idParam, req.params);
    if (id === me(req).id) throw new AppError(409, 'propre_compte', 'Vous ne pouvez pas modifier votre propre accès.');
    return db.transaction(async (tx) => {
      const [before] = await tx.select(columns).from(users).where(eq(users.id, id)).for('update');
      if (!before) throw notFound();
      const [after] = await tx.update(users).set({ ...set, updatedAt: sql`now()` }).where(eq(users.id, id)).returning(columns);
      // Les droits changent : les anciennes sessions s'arrêtent tout de suite.
      await revokeAll(tx, id);
      if ('role' in set) await audit(tx, req, { action: 'admin.role_changed', target: ['user', id], metadata: { from: before.role, to: set.role } });
      else await audit(tx, req, { action: 'admin.status_changed', target: ['user', id], metadata: { from: before.status, to: set.status } });
      return { user: after };
    });
  };
  app.patch('/v1/admin/users/:id/role', admin, async (req) => change(req, parse(roleBody, req.body)));
  app.patch('/v1/admin/users/:id/status', admin, async (req) => change(req, parse(statusBody, req.body)));

  // Le contrôle d'identité se fait hors de l'application. Aucun document n'est stocké ici, seulement le résultat.
  app.post('/v1/admin/users/:id/identity', team, async (req) => {
    const { id } = parse(idParam, req.params);
    const { status } = parse(identityBody, req.body);
    if (id === me(req).id) throw new AppError(409, 'propre_compte', 'Vous ne pouvez pas valider votre propre identité.');
    await db.transaction(async (tx) => {
      const [u] = await tx.update(users).set({ identityStatus: status, updatedAt: sql`now()` }).where(eq(users.id, id)).returning({ email: users.email });
      if (!u) throw notFound();
      await audit(tx, req, { action: 'admin.identity_reviewed', target: ['user', id], metadata: { status } });
      if (status === 'pending') return;
      await notify(tx, id, status === 'verified' ? 'Identité vérifiée' : 'Identité à revoir', status === 'verified' ? 'Merci, tout est en ordre.' : 'Écrivez au support pour connaître la suite.', '#/profil');
      await sendMail(tx, config, { userId: id, email: u.email }, 'identity', { verified: status === 'verified' });
      if (status !== 'verified') return;
      const waiting = await tx.select({ id: simulatedAccounts.id }).from(simulatedAccounts).where(and(eq(simulatedAccounts.userId, id), eq(simulatedAccounts.status, 'pending')));
      for (const w of waiting) {
        const l = (await lockAccount(tx, w.id))!;
        await advance(tx, config, l.a, l.r);
      }
    });
    return { status };
  });
  app.post('/v1/admin/users/:id/vouchers', admin, async (req, reply) => {
    const { id } = parse(idParam, req.params);
    const body = parse(voucherBody, req.body);
    const [u] = await db.select({ id: users.id }).from(users).where(eq(users.id, id));
    if (!u) throw notFound();
    if (id === me(req).id) throw new AppError(409, 'propre_compte', 'Vous ne pouvez pas vous donner un bon.');
    if (body.offerCode && !(await db.select({ id: offers.id }).from(offers).where(and(eq(offers.code, body.offerCode), eq(offers.active, true), eq(offers.kind, 'standard'))))[0]) throw new AppError(400, 'offre_inconnue', "Cette offre n'existe pas.");
    await db.transaction(async (tx) => {
      const v = await grantVoucher(tx, id, { ...body, sourceKey: `admin:${req.id}` });
      await audit(tx, req, { action: 'admin.voucher_granted', target: ['user', id], metadata: { voucher: v!.id, percentBps: body.percentBps, reason: body.reason } });
    });
    return reply.status(201).send({ granted: true });
  });

  /* Comptes simulés */
  app.get('/v1/admin/accounts', team, async (req) => {
    const q = parse(accountsQuery, req.query);
    const rows = await db
      .select({ a: simulatedAccounts, r: accountRules })
      .from(simulatedAccounts)
      .innerJoin(accountRules, eq(accountRules.id, simulatedAccounts.rulesId))
      .where(q.userId ? eq(simulatedAccounts.userId, q.userId) : undefined)
      .orderBy(desc(simulatedAccounts.createdAt), desc(simulatedAccounts.id))
      .limit(q.limit)
      .offset(q.offset);
    await audit(db, req, { action: 'admin.accounts_viewed', metadata: { count: rows.length } });
    return { accounts: rows.map((x) => ({ userId: x.a.userId, ...publicAccount(x.a, x.r) })) };
  });
  app.get('/v1/admin/accounts/:id', team, async (req) => {
    const { id } = parse(idParam, req.params);
    return db.transaction(async (tx) => {
      const loaded = await lockAccount(tx, id);
      if (!loaded) throw notFound();
      const open = loaded.a.status === 'active' ? await settle(tx, ctx, loaded) : await openPositions(tx, id);
      await audit(tx, req, { action: 'admin.data_viewed', target: ['simulated_account', id] });
      return { userId: loaded.a.userId, ...(await accountView(tx, ctx, loaded, open)), syncError: loaded.a.syncError, events: await tx.select({ at: accountEvents.at, kind: accountEvents.kind, data: accountEvents.data }).from(accountEvents).where(eq(accountEvents.accountId, id)).orderBy(desc(accountEvents.id)).limit(100) };
    });
  });
  // Après le contrôle du parcours, un administrateur ouvre le compte récompensé.
  app.post('/v1/admin/accounts/:id/validate', admin, async (req) => {
    const { id } = parse(idParam, req.params);
    const a = await db.transaction(async (tx) => {
      const l = await lockAccount(tx, id);
      if (!l) throw notFound();
      if (l.a.userId === me(req).id) throw new AppError(409, 'propre_compte', 'Vous ne pouvez pas valider votre propre compte.');
      if (l.a.status !== 'pending' || l.a.statusReason !== 'attente_validation') throw new AppError(409, 'etape_invalide', 'Ce compte n’attend pas de validation.');
      await audit(tx, req, { action: 'admin.account_validated', target: ['simulated_account', id] });
      return advance(tx, config, l.a, l.r, { validated: true });
    });
    return { status: a.status, statusReason: a.statusReason };
  });
  // Relie un compte de démonstration créé à la main sur TradeLocker, après l'avoir vraiment lu.
  app.post('/v1/admin/accounts/:id/link', admin, async (req) => {
    const { id } = parse(idParam, req.params);
    const body = parse(linkBody, req.body);
    const tl = ctx.tradelocker;
    if (!tl) throw new AppError(503, 'plateforme_absente', 'TradeLocker n’est pas configuré sur ce serveur.');
    let snapshot;
    try {
      snapshot = await tl.snapshot({ id: body.platformAccountId, accNum: body.accNum });
    } catch (err) {
      req.log.warn({ err }, 'Lecture TradeLocker impossible');
      throw new AppError(502, 'plateforme_injoignable', 'Impossible de lire ce compte sur TradeLocker. Vérifiez le numéro et réessayez.');
    }
    const a = await db.transaction(async (tx) => {
      const l = await lockAccount(tx, id);
      if (!l) throw notFound();
      if (l.a.status !== 'pending' || l.a.platform !== 'tradelocker' || l.a.statusReason !== 'attente_plateforme') throw new AppError(409, 'etape_invalide', 'Ce compte n’attend pas de plateforme.');
      const [used] = await tx.select({ id: simulatedAccounts.id }).from(simulatedAccounts).where(and(eq(simulatedAccounts.platform, 'tradelocker'), eq(simulatedAccounts.platformAccountId, body.platformAccountId)));
      if (used) throw new AppError(409, 'deja_relie', 'Ce compte TradeLocker est déjà relié.');
      if (snapshot.balanceCents !== l.a.sizeCents || snapshot.positions.length) throw new AppError(409, 'solde_different', 'Le compte TradeLocker doit avoir le bon solde de départ et aucune position ouverte.');
      const [saved] = await tx.update(simulatedAccounts).set({ platformAccountId: body.platformAccountId, platformMeta: { accNum: body.accNum, server: body.server } }).where(eq(simulatedAccounts.id, id)).returning();
      await audit(tx, req, { action: 'admin.account_linked', target: ['simulated_account', id], metadata: { platform: 'tradelocker' } });
      return advance(tx, config, saved!, l.r);
    });
    return { status: a.status, statusReason: a.statusReason };
  });
  app.post('/v1/admin/accounts/:id/close', admin, async (req) => {
    const { id } = parse(idParam, req.params);
    const body = parse(closeBody, req.body);
    await db.transaction(async (tx) => {
      const l = await lockAccount(tx, id);
      if (!l) throw notFound();
      if (l.a.platform === 'simulateur') await liquidate(tx, ctx, l, 'admin');
      if (l.a.status !== 'active' && l.a.status !== 'pending') throw new AppError(409, 'compte_arrete', 'Ce compte est déjà arrêté.');
      await endAccount(tx, config, l, { closed: 'admin' });
      await audit(tx, req, { action: 'admin.account_closed', target: ['simulated_account', id], metadata: { note: body.note } });
    });
    return { status: 'closed' };
  });

  /* Versements et remboursements */
  // Montre où envoyer un versement. Donnée sensible : chaque lecture est journalisée.
  app.get('/v1/admin/payouts/:id', admin, async (req) => {
    const { id } = parse(idParam, req.params);
    const [p] = await db.select({ status: payoutRequests.status, amountCents: payoutRequests.amountCents, destination: payoutRequests.destination }).from(payoutRequests).where(eq(payoutRequests.id, id));
    if (!p) throw notFound();
    await audit(db, req, { action: 'admin.payout_viewed', target: ['payout', id] });
    return { payout: { status: p.status, amount: p.amountCents / 100, destination: p.destination && readMethod(config, p.destination) } };
  });
  app.post('/v1/admin/payouts/:id/review', admin, async (req) => {
    const body = parse(payoutBody, req.body);
    await reviewPayout(ctx, req, parse(idParam, req.params).id, me(req).id, body);
    return { done: true };
  });
  app.post('/v1/admin/orders/:id/refund', admin, async (req, reply) => {
    const { id } = parse(idParam, req.params);
    const body = parse(refundBody, req.body);
    const r = await db.transaction(async (tx) => {
      const [o] = await tx.select().from(orders).where(eq(orders.id, id)).for('update');
      if (!o) throw notFound();
      if (o.userId === me(req).id) throw new AppError(409, 'propre_demande', 'Vous ne pouvez pas rembourser votre propre commande.');
      return openRefund(tx, req, o, body.amountCents, body.reason, me(req).id);
    });
    return reply.status(201).send({ refund: { id: r.id, status: r.status, amountCents: r.amountCents } });
  });
  app.post('/v1/admin/refunds/:id/review', admin, async (req) => {
    const { id } = parse(idParam, req.params);
    const body = parse(refundReviewBody, req.body);
    if (body.action === 'approve') await approveRefund(ctx, req, id, me(req).id);
    else if (body.action === 'confirm') await confirmRefund(ctx, req, id, me(req).id, body.reference);
    else
      await db.transaction(async (tx) => {
        const [r] = await tx.update(refunds).set({ status: 'rejected', reviewedBy: me(req).id, updatedAt: sql`now()` }).where(and(eq(refunds.id, id), eq(refunds.status, 'requested'))).returning();
        if (!r) throw notFound();
        const [o] = await tx.select({ userId: orders.userId, email: users.email, provider: orders.paymentProvider }).from(orders).innerJoin(users, eq(users.id, orders.userId)).where(eq(orders.id, r.orderId));
        await audit(tx, req, { action: 'refund.rejected', target: ['order', r.orderId], metadata: { amountCents: r.amountCents } });
        await notify(tx, o!.userId, 'Remboursement refusé', 'Le support peut vous donner la raison.', '#/commandes');
        await sendMail(tx, config, { userId: o!.userId, email: o!.email }, 'refund', { amountCents: r.amountCents, result: 'refusé', test: true });
      });
    const [r] = await db.select({ status: refunds.status }).from(refunds).where(eq(refunds.id, id));
    return { status: r!.status };
  });

  /* Concours */
  app.post('/v1/admin/contests', admin, async (req, reply) => {
    const c = parse(contestBody, req.body);
    const [created] = await db.insert(contests).values({ ...c, status: new Date(c.startsAt).getTime() <= Date.now() ? 'open' : 'planned', startsAt: new Date(c.startsAt), endsAt: new Date(c.endsAt) }).returning();
    await audit(db, req, { action: 'admin.contest_created', target: ['contest', created!.id] });
    return reply.status(201).send({ id: created!.id });
  });
  app.post('/v1/admin/contests/:id/award', admin, async (req) => {
    const { id } = parse(idParam, req.params);
    const winners = await db.transaction(async (tx) => {
      const n = await awardContest(tx, id);
      await audit(tx, req, { action: 'admin.contest_awarded', target: ['contest', id], metadata: { winners: n } });
      return n;
    });
    return { winners };
  });

  /* Support */
  app.get('/v1/admin/tickets/:id', team, async (req) => {
    const { id } = parse(idParam, req.params);
    const [t] = await db.select({ id: tickets.id, subject: tickets.subject, status: tickets.status, userId: tickets.userId, email: users.email }).from(tickets).innerJoin(users, eq(users.id, tickets.userId)).where(eq(tickets.id, id));
    if (!t) throw notFound();
    return { ticket: t, messages: await db.select({ id: ticketMessages.id, fromStaff: ticketMessages.fromStaff, body: ticketMessages.body, createdAt: ticketMessages.createdAt }).from(ticketMessages).where(eq(ticketMessages.ticketId, id)).orderBy(asc(ticketMessages.createdAt)) };
  });
  app.post('/v1/admin/tickets/:id/messages', team, async (req, reply) => {
    const { id } = parse(idParam, req.params);
    const { message } = parse(replyBody, req.body);
    await db.transaction(async (tx) => {
      const [t] = await tx.update(tickets).set({ status: 'answered', updatedAt: sql`now()` }).where(eq(tickets.id, id)).returning();
      if (!t) throw notFound();
      await tx.insert(ticketMessages).values({ ticketId: id, authorId: me(req).id, fromStaff: true, body: message });
      const [u] = await tx.select({ email: users.email }).from(users).where(eq(users.id, t.userId));
      await notify(tx, t.userId, 'Réponse du support', t.subject, `#/support/${id}`);
      await sendMail(tx, config, { userId: t.userId, email: u!.email }, 'support_reply', { subject: t.subject, id });
      await audit(tx, req, { action: 'admin.ticket_answered', target: ['ticket', id] });
    });
    return reply.status(201).send({ id });
  });
  app.post('/v1/admin/tickets/:id/close', team, async (req) => {
    const { id } = parse(idParam, req.params);
    const [t] = await db.update(tickets).set({ status: 'closed', updatedAt: sql`now()` }).where(eq(tickets.id, id)).returning();
    if (!t) throw notFound();
    await audit(db, req, { action: 'admin.ticket_answered', target: ['ticket', id], metadata: { closed: true } });
    return { status: t.status };
  });

  /* Agents : tout est arrêté au départ. Une personne active, plafonne et valide. */
  app.get('/v1/admin/agents', admin, async () => {
    const [stop] = await db.select().from(settings).where(eq(settings.key, 'agents_stopped'));
    const rows = await db.select({ a: agents, spent: sql<number>`coalesce((select sum(x.cost_cents) from agent_actions x where x.agent = ${agents.key} and x.created_at >= date_trunc('month', now()) and x.status <> 'refused'), 0)::float` }).from(agents).orderBy(asc(agents.key));
    return { stopped: stop?.value ?? true, agents: rows.map(({ a, spent }) => ({ ...a, spentCents: spent, permissions: a.permissions.map((p) => ({ name: p, mode: (PERMISSIONS as Record<string, string>)[p] ?? 'never' })), usesModel: a.key === 'support', connected: a.key !== 'support' })) };
  });
  app.patch('/v1/admin/agents/:key', admin, async (req) => {
    const { key } = parse(agentParam, req.params);
    const body = parse(agentBody, req.body);
    if (key === 'support' && body.enabled) throw new AppError(409, 'agent_non_relie', 'L’agent support n’est relié à aucun modèle d’IA : il ne peut pas être activé.');
    const [a] = await db.update(agents).set({ ...body, updatedAt: sql`now()` }).where(eq(agents.key, key)).returning();
    if (!a) throw notFound();
    await audit(db, req, { action: 'admin.agent_changed', target: ['agent', key], metadata: { enabled: a.enabled, monthlyBudgetCents: a.monthlyBudgetCents } });
    return { agent: a };
  });
  app.post('/v1/admin/agents/stop', admin, async (req) => {
    const { stopped } = parse(stopBody, req.body);
    await db.insert(settings).values({ key: 'agents_stopped', value: stopped }).onConflictDoUpdate({ target: settings.key, set: { value: stopped, updatedAt: sql`now()` } });
    await audit(db, req, { action: 'admin.agents_stopped', metadata: { stopped } });
    return { stopped };
  });
  app.post('/v1/admin/agent-actions/:id/review', admin, async (req) => {
    const { id } = parse(idParam, req.params);
    const { approve } = parse(reviewBody, req.body);
    const [a] = await db.update(agentActions).set({ status: approve ? 'approved' : 'rejected', reviewedBy: me(req).id }).where(and(eq(agentActions.id, id), eq(agentActions.status, 'awaiting_approval'))).returning();
    if (!a) throw notFound();
    await audit(db, req, { action: 'admin.agent_action_reviewed', target: ['agent_action', id], metadata: { approve } });
    return { status: a.status };
  });

  /* Surveillance */
  app.get('/v1/admin/jobs', admin, async () => ({ jobs: await db.select().from(jobRuns).orderBy(asc(jobRuns.job)) }));
  app.post('/v1/admin/alerts/:id/resolve', admin, async (req) => {
    const { id } = parse(idParam, req.params);
    const [a] = await db.update(alerts).set({ resolvedAt: sql`now()` }).where(and(eq(alerts.id, id), sql`${alerts.resolvedAt} is null`)).returning();
    if (!a) throw notFound();
    await audit(db, req, { action: 'admin.alert_resolved', target: ['alert', id] });
    return { resolved: true };
  });
  app.get('/v1/admin/audit-logs', admin, async (req) => {
    const q = parse(auditQuery, req.query);
    const rows = await db.select().from(auditLogs).where(and(q.before ? lt(auditLogs.id, q.before) : undefined, q.action ? eq(auditLogs.action, q.action) : undefined)).orderBy(desc(auditLogs.id)).limit(q.limit);
    await audit(db, req, { action: 'admin.audit_viewed', metadata: { count: rows.length } });
    return { logs: rows, nextBefore: rows.length === q.limit ? rows.at(-1)!.id : null };
  });
}
