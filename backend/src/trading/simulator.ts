import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Context } from '../context.js';
import type { Executor } from '../db/client.js';
import { payoutRequests, positions, tradingOrders } from '../db/schema.js';
import { AppError, notFound } from '../errors.js';
import { accountEvent, endAccount, lockAccount, openPositions, saveLedger, type Loaded } from '../services/accounts.js';
import { instrument, marginCents, pnlCents, type Instrument, type SimulatedMarket } from './market.js';
import { nextMidnight, parisDay } from './time.js';

type Position = typeof positions.$inferSelect;
/** Au plus tant d'étapes par contrôle : après une longue panne, le pas s'allonge au lieu de bloquer. */
const MAX_STEPS = 20_000;

const known = (symbol: string): Instrument => {
  const i = instrument(symbol);
  if (!i) throw new AppError(400, 'marche_inconnu', "Ce marché n'existe pas.");
  return i;
};

/** Contrôle un compte depuis le dernier passage jusqu'à maintenant, seconde par seconde, et applique les règles. */
export async function settle(tx: Executor, ctx: Context, loaded: Loaded, now = ctx.now()): Promise<Position[]> {
  const { a, ledger } = loaded;
  let open = await openPositions(tx, a.id);
  if (a.status !== 'active' || a.platform !== 'simulateur') return open;
  const { market } = ctx;
  let t = a.evaluatedAt.getTime();
  if (now <= t) return open;
  let midnight = nextMidnight(t);
  const step = Math.max(1000, Math.ceil((now - t) / MAX_STEPS / 1000) * 1000);
  const equityAt = (at: number) => open.reduce((s, p) => s + value(market, p, at), ledger.balance);

  const close = async (p: Position, at: number, reason: string) => {
    const cents = value(market, p, at);
    await closeRow(tx, market, p, at, reason, cents);
    ledger.setBalance(ledger.balance + cents);
    open = open.filter((x) => x.id !== p.id);
  };

  while (t < now) {
    // Sans position, le compte ne bouge pas : on saute directement au prochain minuit.
    t = Math.min(now, midnight, open.length ? t + step : Infinity);
    if (t === midnight) {
      ledger.startDay(parisDay(t));
      midnight = nextMidnight(t);
    }
    if (await breached(tx, ctx, loaded, equityAt(t), t, close, () => open)) return [];
    for (const p of [...open]) {
      const q = market.quote(known(p.symbol), t);
      const price = p.side === 'buy' ? q.bid : q.ask;
      const up = p.side === 'buy' ? 1 : -1;
      if (p.stopLoss !== null && (price - p.stopLoss) * up <= 0) await close(p, t, 'stop');
      else if (p.takeProfit !== null && (price - p.takeProfit) * up >= 0) await close(p, t, 'objectif');
    }
    // Fermer une position peut relever la limite suiveuse.
    if (await breached(tx, ctx, loaded, equityAt(t), t, close, () => open)) return [];
    if (ledger.passed(open.length)) {
      await saveLedger(tx, loaded, ledger.balance, t);
      await endAccount(tx, ctx.config, loaded, { passed: true }, t);
      return [];
    }
  }
  await saveLedger(tx, loaded, equityAt(now), now);
  return open;
}

const value = (market: SimulatedMarket, p: Position, at: number) => {
  const i = known(p.symbol);
  return pnlCents(i, p.side, p.lots, p.openPrice, market.quote(i, at));
};

async function closeRow(tx: Executor, market: SimulatedMarket, p: Position, at: number, reason: string, cents: number) {
  const q = market.quote(known(p.symbol), at);
  await tx.update(positions).set({ closedAt: new Date(at), closePrice: p.side === 'buy' ? q.bid : q.ask, closeReason: reason, pnlCents: cents }).where(eq(positions.id, p.id));
}

async function breached(tx: Executor, ctx: Context, loaded: Loaded, equity: number, at: number, close: (p: Position, at: number, reason: string) => Promise<void>, open: () => Position[]) {
  const { ledger } = loaded;
  const rule = ledger.breach(equity);
  if (!rule) return false;
  const limit = ledger.floors()[rule === 'perte_totale' ? 'total' : 'daily'];
  for (const p of open()) await close(p, at, 'violation');
  await saveLedger(tx, loaded, ledger.balance, at);
  await endAccount(tx, ctx.config, loaded, { failed: rule, data: { valeur: equity / 100, limite: limit / 100, solde: ledger.balance / 100 } }, at);
  return true;
}

/** Contrôle puis ferme toutes les positions : fin d'un essai, d'un concours ou remboursement. */
export async function liquidate(tx: Executor, ctx: Context, loaded: Loaded, reason: string) {
  const open = await settle(tx, ctx, loaded);
  if (loaded.a.status !== 'active') return;
  const at = loaded.a.evaluatedAt.getTime();
  for (const p of open) {
    const cents = value(ctx.market, p, at);
    await closeRow(tx, ctx.market, p, at, reason, cents);
    loaded.ledger.setBalance(loaded.ledger.balance + cents);
  }
  await saveLedger(tx, loaded, loaded.ledger.balance, at);
}

/** Charge et contrôle le compte d'un client. */
export async function openForTrading(tx: Executor, ctx: Context, accountId: string, userId: string) {
  const loaded = await lockAccount(tx, accountId, userId);
  if (!loaded) throw notFound();
  return { loaded, open: await settle(tx, ctx, loaded) };
}

export interface OrderInput {
  symbol: string;
  side: 'buy' | 'sell';
  lots: number;
  stopLoss?: number | undefined;
  takeProfit?: number | undefined;
}
function checkLevels(side: string, price: number, stopLoss: number | null | undefined, takeProfit: number | null | undefined) {
  const up = side === 'buy' ? 1 : -1;
  if (stopLoss && (price - stopLoss) * up <= 0) throw new AppError(400, 'stop_invalide', `Le stop doit être ${up > 0 ? 'sous le' : 'au-dessus du'} prix actuel.`);
  if (takeProfit && (takeProfit - price) * up <= 0) throw new AppError(400, 'objectif_invalide', `L’objectif doit être ${up > 0 ? 'au-dessus du' : 'sous le'} prix actuel.`);
}

export async function placeOrder(tx: Executor, ctx: Context, accountId: string, userId: string, o: OrderInput) {
  const { loaded, open } = await openForTrading(tx, ctx, accountId, userId);
  const { a, ledger } = loaded;
  // Le contrôle a pu arrêter le compte : ce résultat est gardé, l'ordre est refusé.
  if (a.status !== 'active') return { stopped: true as const };
  if (a.platform !== 'simulateur') throw new AppError(409, 'autre_plateforme', 'Passez vos ordres sur la plateforme de ce compte.');
  const [payout] = await tx.select({ id: payoutRequests.id }).from(payoutRequests).where(and(eq(payoutRequests.accountId, a.id), sql`${payoutRequests.status} in ('requested', 'approved')`));
  if (payout) throw new AppError(409, 'versement_en_cours', 'Le trading reprendra après le traitement de votre demande de versement.');
  if (open.length >= 50) throw new AppError(409, 'trop_de_positions', '50 positions ouvertes au plus.');
  const i = known(o.symbol);
  const now = a.evaluatedAt.getTime();
  const q = ctx.market.quote(i, now);
  const price = o.side === 'buy' ? q.ask : q.bid;
  checkLevels(o.side, o.side === 'buy' ? q.bid : q.ask, o.stopLoss, o.takeProfit);
  const used = open.reduce((s, p) => s + marginCents(known(p.symbol), p.lots, p.openPrice), 0);
  if (used + marginCents(i, o.lots, price) > a.equityCents) throw new AppError(400, 'marge_insuffisante', 'Volume trop grand pour ce compte. Réduisez le nombre de lots.');
  const at = new Date(now);
  const [p] = await tx.insert(positions).values({ accountId, symbol: o.symbol, side: o.side, lots: o.lots, openPrice: price, openedAt: at, stopLoss: o.stopLoss, takeProfit: o.takeProfit }).returning();
  await tx.insert(tradingOrders).values({ accountId, externalId: p!.id, symbol: o.symbol, side: o.side, type: 'market', lots: o.lots, price, status: 'filled', createdAt: at });
  ledger.today.opened++;
  await saveLedger(tx, loaded, a.equityCents + value(ctx.market, p!, now), now, { firstTradeAt: a.firstTradeAt ?? at, lastTradeAt: at });
  if (!a.firstTradeAt || a.firstTradeAt.getTime() === at.getTime()) await accountEvent(tx, a.id, 'premiere_position', { marche: o.symbol }, now);
  return { position: p! };
}

export async function closePosition(tx: Executor, ctx: Context, accountId: string, userId: string, positionId: string) {
  const { loaded, open } = await openForTrading(tx, ctx, accountId, userId);
  if (loaded.a.status !== 'active') return { stopped: true as const };
  const p = open.find((x) => x.id === positionId);
  if (!p) throw notFound();
  const { a, ledger } = loaded;
  const now = a.evaluatedAt.getTime();
  const cents = value(ctx.market, p, now);
  await closeRow(tx, ctx.market, p, now, 'client', cents);
  ledger.setBalance(ledger.balance + cents);
  await saveLedger(tx, loaded, a.equityCents, now);
  const rest = open.filter((x) => x.id !== p.id);
  if (!(await breached(tx, ctx, loaded, a.equityCents, now, async (x, at, reason) => {
    const v = value(ctx.market, x, at);
    await closeRow(tx, ctx.market, x, at, reason, v);
    ledger.setBalance(ledger.balance + v);
    rest.splice(rest.indexOf(x), 1);
  }, () => [...rest])) && ledger.passed(rest.length)) await endAccount(tx, ctx.config, loaded, { passed: true }, now);
  return { pnlCents: cents };
}

export async function changeLevels(tx: Executor, ctx: Context, accountId: string, userId: string, positionId: string, levels: { stopLoss: number | null; takeProfit: number | null }) {
  const { loaded, open } = await openForTrading(tx, ctx, accountId, userId);
  if (loaded.a.status !== 'active') return { stopped: true as const };
  const p = open.find((x) => x.id === positionId);
  if (!p) throw notFound();
  const q = ctx.market.quote(known(p.symbol), loaded.a.evaluatedAt.getTime());
  checkLevels(p.side, p.side === 'buy' ? q.bid : q.ask, levels.stopLoss, levels.takeProfit);
  const [saved] = await tx.update(positions).set(levels).where(and(eq(positions.id, p.id), isNull(positions.closedAt))).returning();
  return { position: saved! };
}
