import { and, eq, sql } from 'drizzle-orm';
import { audit } from '../audit.js';
import type { Context } from '../context.js';
import { orders, simulatedAccounts as accounts, users } from '../db/schema.js';
import { notify } from '../mail/outbox.js';
import { grantVoucher } from './orders.js';

const names = ['Trader', 'VIP', 'VIP Elite'];

/**
 * VIP : 4 comptes amenés au plafond et aucun compte récompensé perdu depuis 4 mois.
 * VIP Elite : 3 mois en VIP et 3 autres comptes au plafond. Seuls les challenges payés au prix normal comptent.
 */
export async function updateVip(ctx: Context) {
  const { db } = ctx;
  const rows = await db
    .select({
      id: users.id, level: users.vipLevel, since: users.vipSince,
      capped: sql<number>`count(*) filter (where ${accounts.status} = 'closed' and ${accounts.statusReason} = 'plafond_atteint')::int`,
      lost: sql<number>`count(*) filter (where ${accounts.status} = 'failed' and ${accounts.closedAt} > now() - interval '4 months')::int`,
      cappedSince: sql<number>`count(*) filter (where ${accounts.status} = 'closed' and ${accounts.statusReason} = 'plafond_atteint' and ${accounts.closedAt} > ${users.vipSince})::int`,
      months: sql<boolean>`coalesce(${users.vipSince} <= now() - interval '3 months', false)`,
    })
    .from(users)
    .innerJoin(accounts, eq(accounts.userId, users.id))
    .innerJoin(orders, eq(orders.id, accounts.orderId))
    .where(and(eq(accounts.kind, 'rewarded'), eq(orders.kind, 'standard'), sql`${orders.amountCents} > 0`))
    .groupBy(users.id);
  let changed = 0;
  for (const u of rows) {
    let level = 0;
    if (u.capped >= 4 && !u.lost) level = u.level === 2 || (u.level === 1 && u.months && u.cappedSince >= 3) ? 2 : 1;
    if (level === u.level) continue;
    changed++;
    await db.transaction(async (tx) => {
      await tx.update(users).set({ vipLevel: level, vipSince: level === 0 ? null : (u.since ?? sql`now()`) }).where(eq(users.id, u.id));
      await audit(tx, null, { action: 'vip.changed', target: ['user', u.id], metadata: { from: u.level, to: level } });
      await notify(tx, u.id, `Statut ${names[level]}`, level ? 'Vos nouveaux avantages sont actifs.' : 'Un compte récompensé perdu suspend le statut pendant 4 mois.', '#/avantages');
      if (level === 1) await grantVoucher(tx, u.id, { reason: 'vip', percentBps: 10_000, offerCode: 'deux-50000', sourceKey: `vip:${u.id}` });
    });
  }
  return changed;
}
