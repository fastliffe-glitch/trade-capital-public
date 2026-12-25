import { and, asc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { Db, Executor } from '../db/client.js';
import { accountRules, offers } from '../db/schema.js';

export const dollars = (cents: number) => cents / 100;

export const publicRules = (r: typeof accountRules.$inferSelect) => ({
  formula: r.formula,
  version: r.version,
  name: r.name,
  targetsBps: r.targetsBps,
  dailyLossBps: r.dailyLossBps,
  maxLossBps: r.maxLossBps,
  trail: r.trail,
  minTradingDays: r.minTradingDays,
  bestDayBps: r.bestDayBps,
  profitShareBps: r.profitShareBps,
  payoutCapBps: r.payoutCapBps,
  firstPayoutDays: r.firstPayoutDays,
});

export const activeOffers = (db: Executor) =>
  db
    .select({ offer: offers, rules: accountRules })
    .from(offers)
    .innerJoin(accountRules, eq(accountRules.id, offers.rulesId))
    .where(and(eq(offers.active, true), eq(accountRules.active, true)))
    .orderBy(asc(offers.kind), asc(accountRules.formula), asc(offers.sizeCents));

export function catalogRoutes(app: FastifyInstance, db: Db) {
  app.get('/v1/catalog', async () => ({
    salesOpen: false,
    offers: (await activeOffers(db)).map(({ offer: o, rules }) => ({
      code: o.code,
      kind: o.kind,
      simulatedSize: dollars(o.sizeCents),
      priceCents: o.priceCents,
      currency: o.currency,
      payoutCap: dollars(o.payoutCapCents),
      status: o.priceCents === null ? 'bientot' : 'prix_annonce',
      rules: publicRules(rules),
    })),
  }));
}
