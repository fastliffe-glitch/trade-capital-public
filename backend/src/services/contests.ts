import { and, asc, count, eq, sql } from 'drizzle-orm';
import type { Context } from '../context.js';
import type { Executor } from '../db/client.js';
import { accountDays, accountRules, contestEntries, contests, simulatedAccounts as accounts, users } from '../db/schema.js';
import { AppError, notFound } from '../errors.js';
import { liquidate } from '../trading/simulator.js';
import { advance, endAccount, insertAccount, lockAccount, requireVerified } from './accounts.js';
import { grantVoucher } from './orders.js';

/** Règles du concours, identiques à site/config.js. */
export const CONTEST = { sizeCents: 5_000_000, minDays: 5, bestDayBps: 4000, formula: 'deux' };
const prizes = [
  { offerCode: 'deux-100000', nextBps: 2000 },
  { offerCode: 'deux-50000', nextBps: 2000 },
  { offerCode: 'deux-25000', nextBps: 1000 },
];

export async function joinContest(tx: Executor, ctx: Context, userId: string, contestId: string, alias: string) {
  if (!ctx.config.CONTEST_OPEN) throw new AppError(409, 'concours_ferme', 'Le concours n’est pas ouvert.');
  await requireVerified(tx, userId);
  // Le verrou sur le concours fait respecter le nombre de places, même avec beaucoup d'inscriptions en même temps.
  const [c] = await tx.select().from(contests).where(eq(contests.id, contestId)).for('update');
  if (!c) throw notFound();
  if (c.status !== 'open' || c.endsAt.getTime() <= Date.now()) throw new AppError(409, 'concours_ferme', 'Le concours n’est pas ouvert.');
  const [mine] = await tx.select().from(contestEntries).where(and(eq(contestEntries.contestId, contestId), eq(contestEntries.userId, userId)));
  if (mine) throw new AppError(409, 'deja_inscrit', 'Vous participez déjà à ce concours.');
  const [n] = await tx.select({ n: count() }).from(contestEntries).where(eq(contestEntries.contestId, contestId));
  if (n!.n >= c.places) throw new AppError(409, 'concours_complet', 'Toutes les places sont prises.');
  const [rules] = await tx.select().from(accountRules).where(and(eq(accountRules.formula, CONTEST.formula), eq(accountRules.active, true)));
  const a = await insertAccount(tx, { userId, rules: rules!, kind: 'contest', sizeCents: CONTEST.sizeCents, platform: 'simulateur', targetCents: null, minTradingDays: CONTEST.minDays, profitShareBps: rules!.profitShareBps, payoutCapCents: 1, expiresAt: c.endsAt });
  await tx.insert(contestEntries).values({ contestId, userId, accountId: a.id, alias });
  return advance(tx, ctx.config, a, rules!);
}

/**
 * Classement : gain net en pourcentage, positions fermées. Une limite dépassée exclut.
 * Égalité : la plus petite perte maximale, puis le premier inscrit.
 */
export async function ranking(db: Executor, contestId: string) {
  const rows = await db
    .select({
      userId: contestEntries.userId, alias: contestEntries.alias, accountId: accounts.id, status: accounts.status, balance: accounts.balanceCents, size: accounts.sizeCents, lowest: accounts.lowestEquityCents, joined: contestEntries.createdAt, finalRank: contestEntries.finalRank,
      days: sql<number>`(select count(*)::int from ${accountDays} d where d.account_id = ${accounts.id} and d.opened > 0)`,
      best: sql<number>`(select coalesce(max(d.pnl_cents), 0)::float from ${accountDays} d where d.account_id = ${accounts.id})`,
    })
    .from(contestEntries)
    .innerJoin(accounts, eq(accounts.id, contestEntries.accountId))
    .where(eq(contestEntries.contestId, contestId))
    .orderBy(asc(contestEntries.createdAt));
  return rows
    .filter((r) => r.status === 'active' || r.status === 'closed')
    .map((r) => {
      const gain = r.balance - r.size;
      return { ...r, gainBps: Math.round((gain / r.size) * 10_000), eligible: gain > 0 && r.days >= CONTEST.minDays && r.best * 10_000 <= CONTEST.bestDayBps * gain, gain };
    })
    .sort((x, y) => Number(y.eligible) - Number(x.eligible) || y.gain - x.gain || y.lowest - x.lowest || +x.joined - +y.joined);
}

/** Ouvre et termine les concours selon leurs dates. */
export async function runContests(ctx: Context) {
  await ctx.db.update(contests).set({ status: 'open' }).where(and(eq(contests.status, 'planned'), sql`${contests.startsAt} <= now()`));
  const ended = await ctx.db.select({ id: contests.id }).from(contests).where(and(eq(contests.status, 'open'), sql`${contests.endsAt} <= now()`));
  for (const c of ended) {
    const list = await ctx.db.select({ id: contestEntries.accountId }).from(contestEntries).innerJoin(accounts, eq(accounts.id, contestEntries.accountId)).where(and(eq(contestEntries.contestId, c.id), eq(accounts.status, 'active')));
    for (const { id } of list)
      await ctx.db.transaction(async (tx) => {
        const loaded = (await lockAccount(tx, id))!;
        await liquidate(tx, ctx, loaded, 'fin_concours');
        if (loaded.a.status === 'active') await endAccount(tx, ctx.config, loaded, { closed: 'duree_terminee' });
      });
    await ctx.db.transaction(async (tx) => {
      const rows = (await ranking(tx, c.id)).filter((r) => r.eligible);
      for (const [i, r] of rows.entries()) await tx.update(contestEntries).set({ finalRank: i + 1 }).where(and(eq(contestEntries.contestId, c.id), eq(contestEntries.userId, r.userId)));
      await tx.update(contests).set({ status: 'ended' }).where(eq(contests.id, c.id));
    });
  }
  return ended.length;
}

/** Remet les lots aux trois premiers. L'identité de chacun doit être vérifiée. */
export async function awardContest(tx: Executor, contestId: string) {
  const [c] = await tx.select().from(contests).where(eq(contests.id, contestId)).for('update');
  if (!c) throw notFound();
  if (c.status !== 'ended') throw new AppError(409, 'etape_invalide', 'Le concours doit être terminé et pas encore récompensé.');
  const winners = await tx.select({ userId: contestEntries.userId, rank: contestEntries.finalRank, identity: users.identityStatus }).from(contestEntries).innerJoin(users, eq(users.id, contestEntries.userId)).where(and(eq(contestEntries.contestId, contestId), sql`${contestEntries.finalRank} <= 3`)).orderBy(asc(contestEntries.finalRank));
  if (winners.some((w) => w.identity !== 'verified')) throw new AppError(409, 'identite_manquante', 'L’identité de chaque gagnant doit être vérifiée avant la remise.');
  for (const w of winners) {
    const p = prizes[w.rank! - 1]!;
    await grantVoucher(tx, w.userId, { reason: 'concours', percentBps: 10_000, offerCode: p.offerCode, sourceKey: `concours:${contestId}:${w.rank}:lot` });
    await grantVoucher(tx, w.userId, { reason: 'concours', percentBps: p.nextBps, sourceKey: `concours:${contestId}:${w.rank}:remise` });
  }
  await tx.update(contests).set({ status: 'awarded' }).where(eq(contests.id, contestId));
  return winners.length;
}
