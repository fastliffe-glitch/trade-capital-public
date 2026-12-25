import { and, asc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { Context } from '../context.js';
import type { Executor } from '../db/client.js';
import { accountRules, offers } from '../db/schema.js';
import { platformNames } from '../services/accounts.js';
import { challengePlatforms, currentPrice } from '../services/orders.js';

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

export function catalogRoutes(app: FastifyInstance, ctx: Context) {
  app.get('/v1/catalog', async () => {
    const list = await activeOffers(ctx.db);
    return {
      salesOpen: ctx.config.SALES_OPEN,
      contestOpen: ctx.config.CONTEST_OPEN,
      /** Aucun prestataire réel n'est validé : un paiement est toujours un test. */
      testPayment: true,
      platforms: challengePlatforms(ctx).map((id) => ({ id, name: platformNames[id] })),
      offers: await Promise.all(
        list.map(async ({ offer: o, rules }) => {
          const priceCents = await currentPrice(ctx.db, o);
          return { code: o.code, kind: o.kind, simulatedSize: dollars(o.sizeCents), priceCents, currency: o.currency, payoutCap: dollars(o.payoutCapCents), status: priceCents === null ? 'bientot' : ctx.config.SALES_OPEN ? 'en_vente_test' : 'prix_annonce', rules: publicRules(rules) };
        }),
      ),
    };
  });
}
