import { and, eq, inArray, isNull, notInArray, sql } from 'drizzle-orm';
import type { Context } from '../context.js';
import { payoutRequests, positions, simulatedAccounts as accounts, tradingOrders } from '../db/schema.js';
import { accountEvent, endAccount, lockAccount, saveLedger } from '../services/accounts.js';
import { parisDay } from './time.js';
import type { Snapshot } from './tradelocker.js';

/** Lit un compte TradeLocker, enregistre ses positions et applique les mêmes règles que le simulateur. */
export async function applySnapshot(ctx: Context, accountId: string, s: Snapshot, at = ctx.now()) {
  return ctx.db.transaction(async (tx) => {
    const loaded = await lockAccount(tx, accountId);
    if (!loaded || loaded.a.status !== 'active') return;
    const { a, ledger } = loaded;
    if (a.syncFailures) await accountEvent(tx, a.id, 'synchronisation_reprise', { echecs: a.syncFailures });

    const [payout] = await tx.select({ id: payoutRequests.id }).from(payoutRequests).where(and(eq(payoutRequests.accountId, a.id), sql`${payoutRequests.status} in ('requested', 'approved')`));
    // Pendant un versement, l'équipe retire le gain sur la plateforme : ce n'est pas une perte.
    const before = ledger.balance;
    if (!payout) {
      ledger.startDay(parisDay(at));
      ledger.setBalance(s.balanceCents);
    } else ledger.balance = s.balanceCents;

    let firstTradeAt = a.firstTradeAt;
    let lastTradeAt = a.lastTradeAt;
    for (const p of s.positions) {
      const [created] = await tx.insert(positions).values({ accountId, ...p }).onConflictDoUpdate({ target: [positions.accountId, positions.externalId], set: { lots: p.lots, openPrice: p.openPrice, stopLoss: p.stopLoss, takeProfit: p.takeProfit } }).returning({ isNew: sql<boolean>`xmax = 0` });
      if (!created!.isNew) continue;
      const day = ledger.days.find((d) => d.day === parisDay(p.openedAt.getTime()));
      if (day) day.opened++;
      if (!firstTradeAt || p.openedAt < firstTradeAt) firstTradeAt = p.openedAt;
      if (!lastTradeAt || p.openedAt > lastTradeAt) lastTradeAt = p.openedAt;
    }
    for (const { positionId: _, ...o } of s.orders) await tx.insert(tradingOrders).values({ accountId, ...o }).onConflictDoUpdate({ target: [tradingOrders.accountId, tradingOrders.externalId], set: { status: o.status, price: o.price } });

    // Une position ouverte et fermée entre deux lectures n'est visible que dans l'historique des ordres.
    const done = s.orders.filter((o) => o.positionId && o.status.toLowerCase() === 'filled').sort((x, y) => +x.createdAt - +y.createdAt);
    const stillOpen = new Set(s.positions.map((p) => p.externalId));
    for (const id of new Set(done.map((o) => o.positionId!))) {
      if (stillOpen.has(id)) continue;
      const [first, ...rest] = done.filter((o) => o.positionId === id);
      const last = rest.at(-1);
      if (!last || first!.price === null) continue;
      const [row] = await tx
        .insert(positions)
        .values({ accountId, externalId: id, symbol: first!.symbol, side: first!.side, lots: first!.lots, openPrice: first!.price, openedAt: first!.createdAt, closedAt: last.createdAt, closePrice: last.price, closeReason: 'plateforme' })
        .onConflictDoUpdate({ target: [positions.accountId, positions.externalId], set: { closedAt: last.createdAt, closePrice: last.price, closeReason: 'plateforme' } })
        .returning({ isNew: sql<boolean>`xmax = 0` });
      const day = row!.isNew && first!.createdAt >= a.evaluatedAt && ledger.days.find((d) => d.day === parisDay(first!.createdAt.getTime()));
      if (day) {
        day.opened++;
        firstTradeAt ??= first!.createdAt;
        lastTradeAt = first!.createdAt;
      }
    }
    // Position disparue sans trace dans l'historique : fermée, résultat inconnu.
    const ids = [...stillOpen];
    await tx.update(positions).set({ closedAt: new Date(at), closeReason: 'plateforme' }).where(and(eq(positions.accountId, accountId), isNull(positions.closedAt), ids.length ? notInArray(positions.externalId, ids) : undefined));

    await saveLedger(tx, loaded, s.equityCents, at, { syncedAt: new Date(at), syncError: null, syncFailures: 0, firstTradeAt, lastTradeAt });
    if (before !== s.balanceCents) await accountEvent(tx, a.id, 'solde', { avant: before / 100, apres: s.balanceCents / 100 }, at);
    if (payout) return;
    const rule = ledger.breach(s.equityCents);
    if (rule) await endAccount(tx, ctx.config, loaded, { failed: rule, data: { valeur: s.equityCents / 100, limite: ledger.floors()[rule === 'perte_totale' ? 'total' : 'daily'] / 100, solde: ledger.balance / 100 } }, at);
    else if (ledger.passed(s.positions.length)) await endAccount(tx, ctx.config, loaded, { passed: true }, at);
  });
}

/** Lit tous les comptes TradeLocker. L'échec d'un compte n'arrête pas les autres. */
export async function syncTradeLocker(ctx: Context) {
  const tl = ctx.tradelocker;
  if (!tl) return { ok: 0, failed: 0 };
  const rows = await ctx.db.select().from(accounts).where(and(eq(accounts.platform, 'tradelocker'), inArray(accounts.status, ['active', 'failed', 'closed', 'passed']), sql`(${accounts.status} = 'active' or coalesce((${accounts.platformMeta}->>'stopped')::boolean, false) = false)`));
  let ok = 0;
  let failed = 0;
  for (const a of rows) {
    const target = { id: a.platformAccountId!, accNum: a.platformMeta?.accNum ?? 0 };
    try {
      if (a.status === 'active') await applySnapshot(ctx, a.id, await tl.snapshot(target));
      else {
        // Compte arrêté chez nous : on redemande la fermeture tant qu'une position reste ouverte.
        const s = await tl.snapshot(target);
        if (s.positions.length) await tl.closeAll(target);
        else {
          await ctx.db.update(accounts).set({ platformMeta: { ...a.platformMeta, stopped: true } }).where(eq(accounts.id, a.id));
          await ctx.db.update(positions).set({ closedAt: sql`now()`, closeReason: 'violation' }).where(and(eq(positions.accountId, a.id), isNull(positions.closedAt)));
          await accountEvent(ctx.db, a.id, 'positions_fermees_plateforme');
        }
      }
      ok++;
    } catch (e) {
      failed++;
      await ctx.db.update(accounts).set({ syncError: String(e instanceof Error ? e.message : e).slice(0, 300), syncFailures: sql`${accounts.syncFailures} + 1` }).where(eq(accounts.id, a.id));
      if (!a.syncFailures) await accountEvent(ctx.db, a.id, 'synchronisation_perdue');
    }
  }
  return { ok, failed };
}
