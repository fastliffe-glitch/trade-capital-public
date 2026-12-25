import { and, asc, desc, eq, isNotNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../audit.js';
import type { Context } from '../context.js';
import type { Executor } from '../db/client.js';
import { accountDays, accountEvents, accountRules, offers, payoutRequests, positions, simulatedAccounts as accounts, tradingOrders, users } from '../db/schema.js';
import { AppError, notFound, parse } from '../errors.js';
import { me, type Guard } from '../security/guard.js';
import { accountLabel, createTrial, endAccount, lockAccount, openPositions, platformNames, requireVerified, type Loaded, type Platform } from '../services/accounts.js';
import { instrument, instruments, pnlCents } from '../trading/market.js';
import { changeLevels, closePosition, liquidate, placeOrder, settle } from '../trading/simulator.js';
import { dollars, publicRules } from './catalog.js';

const createBody = z.strictObject({
  formula: z.enum(['deux', 'une', 'direct'], 'Formule inconnue'),
  size: z.int('Taille invalide').positive().max(1_000_000),
});
export const idParam = z.strictObject({ id: z.uuid('Identifiant invalide') });
const positionParams = z.strictObject({ id: z.uuid(), positionId: z.uuid() });
const price = z.number().positive().max(10_000_000);
const orderBody = z.strictObject({
  symbol: z.string().max(20),
  side: z.enum(['buy', 'sell']),
  lots: z.number().min(0.01, 'Au moins 0,01 lot').max(100, '100 lots au plus').refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, 'Deux chiffres après la virgule au plus'),
  stopLoss: price.optional(),
  takeProfit: price.optional(),
});
const levelsBody = z.strictObject({ stopLoss: price.nullable(), takeProfit: price.nullable() });
const candlesQuery = z.strictObject({ symbol: z.string().max(20), step: z.coerce.number().pipe(z.literal([5, 60, 300, 3600])).default(60), count: z.coerce.number().int().min(10).max(120).default(70) });
export const accountBodies = { createBody, orderBody, levelsBody };

export const publicAccount = (a: typeof accounts.$inferSelect, r: typeof accountRules.$inferSelect) => ({
  id: a.id,
  label: accountLabel(a, r),
  kind: a.kind,
  status: a.status,
  statusReason: a.statusReason,
  phase: a.phase,
  simulated: true,
  simulatedSize: dollars(a.sizeCents),
  simulatedBalance: dollars(a.balanceCents),
  simulatedEquity: dollars(a.equityCents),
  target: a.targetCents === null ? null : dollars(a.targetCents),
  minTradingDays: a.minTradingDays,
  profitShareBps: a.profitShareBps,
  payoutCap: dollars(a.payoutCapCents),
  paidOut: dollars(a.paidOutCents),
  platform: a.platform,
  platformName: platformNames[a.platform as Platform] ?? null,
  platformLogin: a.platformAccountId,
  platformServer: a.platformMeta?.server ?? null,
  /** Vrai seulement si une plateforme externe est reliée. Le simulateur interne n'en est pas une. */
  tradingConnected: a.platform === 'tradelocker' && a.platformAccountId !== null,
  syncedAt: a.syncedAt,
  syncProblem: a.syncFailures > 0,
  rules: publicRules(r),
  startsAt: a.startsAt,
  expiresAt: a.expiresAt,
  createdAt: a.createdAt,
  closedAt: a.closedAt,
});

const publicPosition = (p: typeof positions.$inferSelect) => ({ id: p.id, symbol: p.symbol, side: p.side, lots: p.lots, openPrice: p.openPrice, openedAt: p.openedAt, stopLoss: p.stopLoss, takeProfit: p.takeProfit, closePrice: p.closePrice, closedAt: p.closedAt, closeReason: p.closeReason, pnl: p.pnlCents === null ? null : dollars(p.pnlCents) });

/** Tout ce que l'espace trader affiche en direct. Les limites viennent du moteur de règles du serveur. */
export async function accountView(db: Executor, ctx: Context, { a, r, ledger }: Loaded, open: Array<typeof positions.$inferSelect>) {
  const f = ledger.floors();
  const gain = a.balanceCents - a.sizeCents;
  const at = a.evaluatedAt.getTime();
  const [payout] = await db.select({ id: payoutRequests.id }).from(payoutRequests).where(and(eq(payoutRequests.accountId, a.id), sql`${payoutRequests.status} in ('requested', 'approved')`));
  return {
    account: publicAccount(a, r),
    metrics: {
      at: a.evaluatedAt,
      balance: dollars(a.balanceCents),
      equity: dollars(a.equityCents),
      lowestEquity: dollars(a.lowestEquityCents),
      gain: dollars(gain),
      dayStart: dollars(a.dayStartCents),
      dailyLossLimit: dollars(f.daily),
      totalLossLimit: dollars(f.total),
      dailyLossUsed: dollars(Math.max(0, a.dayStartCents - a.equityCents)),
      dailyLossAllowed: dollars(a.dayStartCents - f.daily),
      totalLossUsed: dollars(Math.max(0, (ledger.rules.trail === 'none' ? a.sizeCents : Math.min(a.peakCents, f.total + Math.round((a.sizeCents * r.maxLossBps) / 10_000))) - a.equityCents)),
      totalLossAllowed: dollars(Math.round((a.sizeCents * r.maxLossBps) / 10_000)),
      tradedDays: ledger.tradedDays,
      bestDay: dollars(ledger.bestDay),
      bestDayShareBps: gain > 0 ? Math.round((ledger.bestDay * 10_000) / gain) : null,
      consistent: ledger.consistent,
    },
    payoutPending: payout !== undefined,
    positions: open.map((p) => {
      const i = a.platform === 'simulateur' && instrument(p.symbol);
      return { ...publicPosition(p), pnl: i ? dollars(pnlCents(i, p.side, p.lots, p.openPrice, ctx.market.quote(i, at))) : null };
    }),
  };
}

export function accountRoutes(app: FastifyInstance, ctx: Context, guard: Guard) {
  const { db } = ctx;
  const mine = { preHandler: guard.signedIn };

  app.get('/v1/market', async () => ({
    simulated: true,
    notice: 'Marché fictif : ces prix sont générés par Trade Capital et ne suivent aucun vrai cours.',
    instruments: instruments.map(({ scale: _, base: __, ...i }) => ({ ...i, ...ctx.market.quote(instrument(i.symbol)!, ctx.now()) })),
  }));
  app.get('/v1/market/candles', async (req) => {
    const q = parse(candlesQuery, req.query);
    const i = instrument(q.symbol);
    if (!i) throw notFound();
    return { simulated: true, candles: ctx.market.candles(i, q.step, q.count, ctx.now()) };
  });

  // Seuls les essais gratuits se créent ici. Un compte de challenge vient toujours d'une commande payée.
  app.post('/v1/accounts', mine, async (req, reply) => {
    const body = parse(createBody, req.body);
    const userId = me(req).id;
    const result = await db.transaction(async (tx) => {
      // Verrou : deux demandes en même temps ne créent pas deux essais actifs.
      await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
      await requireVerified(tx, userId);
      const [found] = await tx
        .select({ rules: accountRules, offer: offers })
        .from(offers)
        .innerJoin(accountRules, eq(accountRules.id, offers.rulesId))
        .where(and(eq(accountRules.formula, body.formula), eq(accountRules.active, true), eq(offers.active, true), eq(offers.kind, 'standard'), eq(offers.sizeCents, body.size * 100)));
      if (!found) throw new AppError(400, 'taille_indisponible', "Cette taille n'existe pas pour cette formule.");
      const old = await tx.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.userId, userId), eq(accounts.kind, 'trial'), eq(accounts.status, 'active')));
      for (const o of old) {
        const loaded = (await lockAccount(tx, o.id))!;
        await liquidate(tx, ctx, loaded, 'remplace');
        if (loaded.a.status === 'active') await endAccount(tx, ctx.config, loaded, { closed: 'remplace' });
        await audit(tx, req, { action: 'account.closed', target: ['simulated_account', o.id], metadata: { reason: 'remplace' } });
      }
      const created = await createTrial(tx, ctx.config, userId, found.rules, found.offer.sizeCents);
      await audit(tx, req, { action: 'account.created', target: ['simulated_account', created.id], metadata: { kind: 'trial', formula: body.formula, size: body.size } });
      return publicAccount(created, found.rules);
    });
    return reply.status(201).send({ account: result });
  });

  app.get('/v1/accounts', mine, async (req) => {
    const rows = await db
      .select({ a: accounts, r: accountRules })
      .from(accounts)
      .innerJoin(accountRules, eq(accountRules.id, accounts.rulesId))
      .where(eq(accounts.userId, me(req).id))
      .orderBy(desc(accounts.createdAt))
      .limit(100);
    return { accounts: rows.map((x) => publicAccount(x.a, x.r)) };
  });

  app.get('/v1/accounts/:id', mine, async (req) => {
    const { id } = parse(idParam, req.params);
    return db.transaction(async (tx) => {
      const loaded = await lockAccount(tx, id, me(req).id);
      if (!loaded) throw notFound();
      const open = loaded.a.status === 'active' ? await settle(tx, ctx, loaded) : await openPositions(tx, id);
      return accountView(tx, ctx, loaded, open);
    });
  });

  // Journal complet : jours tradés, positions fermées, ordres et événements.
  app.get('/v1/accounts/:id/history', mine, async (req) => {
    const { id } = parse(idParam, req.params);
    const [row] = await db.select({ a: accounts, r: accountRules }).from(accounts).innerJoin(accountRules, eq(accountRules.id, accounts.rulesId)).where(and(eq(accounts.id, id), eq(accounts.userId, me(req).id)));
    if (!row) throw notFound();
    const [days, trades, orders, events] = [
      await db.select().from(accountDays).where(eq(accountDays.accountId, id)).orderBy(asc(accountDays.day)).limit(400),
      await db.select().from(positions).where(and(eq(positions.accountId, id), isNotNull(positions.closedAt))).orderBy(desc(positions.closedAt)).limit(200),
      await db.select().from(tradingOrders).where(eq(tradingOrders.accountId, id)).orderBy(desc(tradingOrders.createdAt)).limit(200),
      await db.select().from(accountEvents).where(eq(accountEvents.accountId, id)).orderBy(desc(accountEvents.id)).limit(200),
    ];
    const wins = trades.filter((t) => (t.pnlCents ?? 0) > 0);
    const losses = trades.filter((t) => (t.pnlCents ?? 0) < 0);
    const sum = (list: typeof trades) => list.reduce((s, t) => s + (t.pnlCents ?? 0), 0);
    return {
      days: days.map((d) => ({ day: d.day, start: dollars(d.startCents), pnl: dollars(d.pnlCents), opened: d.opened })),
      stats: { trades: trades.length, winRate: trades.length ? wins.length / trades.length : null, averageWin: wins.length ? dollars(Math.round(sum(wins) / wins.length)) : null, averageLoss: losses.length ? dollars(Math.round(sum(losses) / losses.length)) : null, profitFactor: losses.length ? sum(wins) / -sum(losses) : null },
      trades: trades.map(publicPosition),
      orders: orders.map((o) => ({ id: o.id, symbol: o.symbol, side: o.side, type: o.type, lots: o.lots, price: o.price, status: o.status, createdAt: o.createdAt })),
      events: events.map((e) => ({ id: e.id, at: e.at, kind: e.kind, data: e.data })),
    };
  });

  // Si le contrôle arrête le compte pendant la demande, l'arrêt est gardé et la demande est refusée.
  const refuseStopped = <T extends object>(r: T): Exclude<T, { stopped: true }> => {
    if ('stopped' in r) throw new AppError(409, 'compte_arrete', 'Ce compte n’accepte plus de position.');
    return r as Exclude<T, { stopped: true }>;
  };
  app.post('/v1/accounts/:id/positions', mine, async (req, reply) => {
    const { id } = parse(idParam, req.params);
    const body = parse(orderBody, req.body);
    const r = refuseStopped(await db.transaction((tx) => placeOrder(tx, ctx, id, me(req).id, body)));
    return reply.status(201).send({ position: publicPosition(r.position) });
  });
  app.post('/v1/accounts/:id/positions/:positionId/close', mine, async (req) => {
    const { id, positionId } = parse(positionParams, req.params);
    const r = refuseStopped(await db.transaction((tx) => closePosition(tx, ctx, id, me(req).id, positionId)));
    return { pnl: dollars(r.pnlCents) };
  });
  app.patch('/v1/accounts/:id/positions/:positionId', mine, async (req) => {
    const { id, positionId } = parse(positionParams, req.params);
    const body = parse(levelsBody, req.body);
    const r = refuseStopped(await db.transaction((tx) => changeLevels(tx, ctx, id, me(req).id, positionId, body)));
    return { position: publicPosition(r.position) };
  });
}

