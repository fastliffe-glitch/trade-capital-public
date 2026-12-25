import { and, desc, eq } from 'drizzle-orm';
import { createRequire } from 'node:module';
import { z } from 'zod';
import { audit } from './audit.js';
import type { Db } from './db/client.js';
import { accountRules, offers } from './db/schema.js';

const part = z.number().gt(0).max(1);
const site = z.object({
  cap: part,
  share: part,
  firstPayout: z.int().min(0),
  formulas: z.record(
    z.string(),
    z.object({ name: z.string(), targets: z.array(part), daily: part, max: part, trail: z.enum(['', 'day', 'live']), minDays: z.int().min(0), cons: z.number().min(0).max(1), prices: z.record(z.string().regex(/^\d+$/), z.number().positive().nullable()) }),
  ),
  launch: z.object({ sales: z.int().positive(), then: z.record(z.string(), z.number().positive()) }),
  welcome: z.object({ formula: z.string(), size: z.int().positive(), price: z.number().positive(), cap: z.number().positive() }),
});

const bps = (v: number) => Math.round(v * 10_000);
const cents = (v: number) => Math.round(v * 100);
const trails = { '': 'none', day: 'end_of_day', live: 'live' } as const;
const same = (a: Record<string, unknown>, b: Record<string, unknown>) => Object.keys(b).every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));

export const readSiteConfig = (path: string) => site.parse(createRequire(import.meta.url)(path));

/**
 * Copie dans la base les règles et les prix de site/config.js, qui reste la seule source.
 * Un changement crée une nouvelle version : les comptes et commandes existants gardent la leur.
 */
export async function syncCatalog(db: Db, input: unknown) {
  const c = site.parse(input);
  return db.transaction(async (tx) => {
    let changed = 0;
    const ruleIds = new Map<string, string>();
    for (const [formula, f] of Object.entries(c.formulas)) {
      const want = {
        name: f.name, targetsBps: f.targets.map(bps), dailyLossBps: bps(f.daily), maxLossBps: bps(f.max), trail: trails[f.trail], minTradingDays: f.minDays,
        bestDayBps: f.cons ? bps(f.cons) : null, profitShareBps: bps(c.share), payoutCapBps: bps(c.cap), firstPayoutDays: c.firstPayout,
      };
      const [last] = await tx.select().from(accountRules).where(eq(accountRules.formula, formula)).orderBy(desc(accountRules.version)).limit(1).for('update');
      if (last?.active && same(last, want)) {
        ruleIds.set(formula, last.id);
        continue;
      }
      if (last) await tx.update(accountRules).set({ active: false }).where(eq(accountRules.formula, formula));
      const [row] = await tx.insert(accountRules).values({ formula, version: (last?.version ?? 0) + 1, ...want }).returning({ id: accountRules.id });
      ruleIds.set(formula, row!.id);
      changed++;
    }

    const wanted = Object.entries(c.formulas).flatMap(([formula, f]) =>
      Object.entries(f.prices).map(([size, price]) => ({
        code: `${formula}-${size}`, kind: 'standard' as const, rulesId: ruleIds.get(formula)!, sizeCents: cents(+size), priceCents: price === null ? null : cents(price), currency: 'EUR', payoutCapCents: cents(+size * c.cap),
        nextPriceCents: price !== null && formula === c.welcome.formula && c.launch.then[size] ? cents(c.launch.then[size]) : null, nextPriceAfter: price !== null && formula === c.welcome.formula && c.launch.then[size] ? c.launch.sales : null,
      })),
    ) as Array<Pick<typeof offers.$inferInsert, 'code' | 'rulesId' | 'sizeCents' | 'priceCents' | 'currency' | 'payoutCapCents' | 'nextPriceCents' | 'nextPriceAfter'> & { kind: 'standard' | 'welcome' }>;
    const w = c.welcome;
    const welcomeRules = ruleIds.get(w.formula);
    if (!welcomeRules) throw new Error("La formule de l'offre de bienvenue n'existe pas.");
    wanted.push({ code: `bienvenue-${w.size}`, kind: 'welcome', rulesId: welcomeRules, sizeCents: cents(w.size), priceCents: cents(w.price), currency: 'EUR', payoutCapCents: cents(w.cap), nextPriceCents: null, nextPriceAfter: null });

    const current = await tx.select().from(offers).where(eq(offers.active, true));
    for (const o of current)
      if (!wanted.some((x) => x.code === o.code && same(o, x))) {
        await tx.update(offers).set({ active: false }).where(and(eq(offers.id, o.id)));
        changed++;
      }
    for (const x of wanted)
      if (!current.some((o) => o.code === x.code && same(o, x))) {
        await tx.insert(offers).values(x);
        changed++;
      }
    if (changed) await audit(tx, null, { action: 'cli.catalog_synced', metadata: { changes: changed } });
    return { formulas: ruleIds.size, offers: wanted.length, changes: changed };
  });
}
