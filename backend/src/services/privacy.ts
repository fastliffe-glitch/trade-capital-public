import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import { audit } from '../audit.js';
import type { Context } from '../context.js';
import type { Executor } from '../db/client.js';
import { backupCodes, contestEntries, contests, emails, emailTokens, invoices, notifications, orders, payoutRequests, positions, refunds, sessions, simulatedAccounts as accounts, ticketMessages, tickets, users, vouchers } from '../db/schema.js';
import { AppError } from '../errors.js';
import { sendMail } from '../mail/outbox.js';
import { liquidate } from '../trading/simulator.js';
import { endAccount, lockAccount } from './accounts.js';
import { dropOrder } from './orders.js';

/** Copie de toutes les données d'une personne, lisible par une machine. Aucun secret : ni mot de passe, ni jeton, ni clé. */
export async function exportData(db: Executor, id: string) {
  const [u] = await db.select().from(users).where(eq(users.id, id));
  const { passwordHash: _p, totpSecret: _s, totpLastStep: _l, payoutMethod: _m, id: _i, ...profil } = u!;
  const mine = await db.select({ id: accounts.id }).from(accounts).where(eq(accounts.userId, id));
  const bought = await db.select().from(orders).where(eq(orders.userId, id)).orderBy(asc(orders.createdAt));
  const ids = mine.map((a) => a.id);
  const orderIds = bought.map((o) => o.id);
  const talks = await db.select().from(tickets).where(eq(tickets.userId, id)).orderBy(asc(tickets.createdAt));
  return {
    creeLe: new Date(),
    profil,
    comptesSimules: await db.select().from(accounts).where(eq(accounts.userId, id)).orderBy(asc(accounts.createdAt)),
    positions: ids.length ? await db.select().from(positions).where(inArray(positions.accountId, ids)).orderBy(asc(positions.openedAt)) : [],
    commandes: bought,
    factures: orderIds.length ? await db.select().from(invoices).where(inArray(invoices.orderId, orderIds)) : [],
    versements: (await db.select().from(payoutRequests).where(eq(payoutRequests.userId, id))).map(({ destination: _d, reviewedBy: _r, ...p }) => p),
    bons: await db.select().from(vouchers).where(eq(vouchers.userId, id)),
    concours: await db.select().from(contestEntries).where(eq(contestEntries.userId, id)),
    support: await Promise.all(talks.map(async (t) => ({ ...t, messages: await db.select({ equipe: ticketMessages.fromStaff, texte: ticketMessages.body, date: ticketMessages.createdAt }).from(ticketMessages).where(eq(ticketMessages.ticketId, t.id)).orderBy(asc(ticketMessages.createdAt)) }))),
    notifications: await db.select().from(notifications).where(eq(notifications.userId, id)),
    connexions: await db.select({ ouverte: sessions.createdAt, vue: sessions.lastSeenAt, ip: sessions.ip, appareil: sessions.userAgent }).from(sessions).where(eq(sessions.userId, id)),
  };
}

/**
 * Supprime un compte à la demande de la personne. Les données personnelles sont effacées.
 * Restent, sans nom : les comptes simulés et le journal. Restent entières : les commandes payées et leurs factures, imposées par la loi.
 */
export async function deleteUser(tx: Executor, ctx: Context, req: FastifyRequest, id: string) {
  const [u] = await tx.select().from(users).where(eq(users.id, id)).for('update');
  if (!u || u.status !== 'active') throw new AppError(409, 'compte_ferme', 'Ce compte est déjà fermé.');
  if (u.role !== 'trader') throw new AppError(403, 'compte_equipe', "Un compte de l'équipe ne se supprime pas ici. Un administrateur doit d'abord changer son rôle.");
  const [payout] = await tx.select({ id: payoutRequests.id }).from(payoutRequests).where(and(eq(payoutRequests.userId, id), inArray(payoutRequests.status, ['requested', 'approved']))).limit(1);
  if (payout) throw new AppError(409, 'versement_en_cours', 'Un versement est en cours. Attendez son paiement avant de supprimer votre compte.');
  const [refund] = await tx.select({ id: refunds.id }).from(refunds).innerJoin(orders, eq(orders.id, refunds.orderId)).where(and(eq(orders.userId, id), inArray(refunds.status, ['requested', 'processing', 'failed']))).limit(1);
  if (refund) throw new AppError(409, 'remboursement_en_cours', 'Un remboursement est en cours. Attendez sa fin avant de supprimer votre compte.');

  const open = await tx.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.userId, id), inArray(accounts.status, ['active', 'pending'])));
  for (const a of open) {
    const l = (await lockAccount(tx, a.id))!;
    if (l.a.status === 'active' && l.a.platform === 'simulateur') await liquidate(tx, ctx, l, 'suppression');
    // Une limite dépassée pendant la fermeture garde sa vraie raison.
    if (l.a.status === 'active' || l.a.status === 'pending') await endAccount(tx, ctx.config, l, { closed: 'suppression' });
  }
  const unpaid = await tx.select({ id: orders.id }).from(orders).where(and(eq(orders.userId, id), inArray(orders.status, ['draft', 'awaiting_payment'])));
  const checkouts = (await Promise.all(unpaid.map((o) => dropOrder(tx, o.id, 'cancelled')))).flat();
  await tx.update(orders).set({ billing: null }).where(and(eq(orders.userId, id), inArray(orders.status, ['cancelled', 'expired'])));
  await tx.update(vouchers).set({ revokedAt: sql`now()` }).where(and(eq(vouchers.userId, id), sql`${vouchers.usedOrderId} is null and ${vouchers.revokedAt} is null`));
  // Un résultat déjà récompensé reste au classement, sans le pseudo.
  await tx.delete(contestEntries).where(and(eq(contestEntries.userId, id), inArray(contestEntries.contestId, tx.select({ id: contests.id }).from(contests).where(ne(contests.status, 'awarded')))));
  await tx.update(contestEntries).set({ alias: `supprime-${id.slice(0, 8)}` }).where(eq(contestEntries.userId, id));
  await tx.delete(tickets).where(eq(tickets.userId, id));
  await tx.update(payoutRequests).set({ destination: null }).where(eq(payoutRequests.userId, id));
  for (const t of [sessions, emailTokens, notifications, emails, backupCodes]) await tx.delete(t).where(eq(t.userId, id));

  const paid = await tx.$count(orders, and(eq(orders.userId, id), inArray(orders.status, ['paid', 'refunded'])));
  await sendMail(tx, ctx.config, { email: u.email }, 'account_deleted', { kept: paid > 0 });
  await tx
    .update(users)
    .set({ email: `supprime-${id}@compte.invalid`, passwordHash: 'supprime', displayName: 'Compte supprimé', status: 'closed', country: null, marketingConsentAt: null, emailVerifiedAt: null, totpSecret: null, totpEnabledAt: null, totpLastStep: null, payoutMethod: null, referralCode: sql`upper(substr(md5(gen_random_uuid()::text), 1, 8))`, deletedAt: sql`now()`, updatedAt: sql`now()` })
    .where(eq(users.id, id));
  await audit(tx, req, { action: 'profile.deleted', target: ['user', id], metadata: { factures: paid > 0 } });
  return checkouts;
}
