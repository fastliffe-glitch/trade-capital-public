import { and, eq, inArray, isNotNull, lte, sql } from 'drizzle-orm';
import { runAgents } from '../agents/index.js';
import { audit } from '../audit.js';
import type { Context } from '../context.js';
import { alerts, emails, emailTokens, jobRuns, notifications, orders, pageViews, positions, refunds, sessions, simulatedAccounts as accounts, users } from '../db/schema.js';
import { createMailer, deliverMails, notify, sendMail } from '../mail/outbox.js';
import { providerNamed } from '../payments/provider.js';
import { accountEvent, accountLabel, advance, endAccount, lockAccount, openPositions, TRIAL } from '../services/accounts.js';
import { alert } from '../services/alerts.js';
import { runContests } from '../services/contests.js';
import { dropOrder, grantReferralVouchers } from '../services/orders.js';
import { updateVip } from '../services/vip.js';
import { liquidate, settle } from '../trading/simulator.js';
import { syncTradeLocker } from '../trading/sync.js';

const INACTIVE_DAYS = 30;
const WARN_BEFORE_DAYS = 7;

/** Traite chaque ligne dans sa propre transaction. Une ligne en échec n'arrête pas les autres, puis la tâche est signalée. */
async function each(ids: Array<{ id: string }>, work: (id: string) => Promise<unknown>) {
  const errors: unknown[] = [];
  for (const { id } of ids) await work(id).catch((e: unknown) => errors.push(e));
  if (errors.length) throw new AggregateError(errors, `${errors.length} élément(s) sur ${ids.length} en échec : ${errors[0] instanceof Error ? errors[0].message.split('\n')[0] : 'erreur'}`);
}
const select = (ctx: Context, where: ReturnType<typeof and>, limit = 500) => ctx.db.select({ id: accounts.id }).from(accounts).where(where).limit(limit);

/** Contrôle en continu les comptes du simulateur qui ont une position ouverte. */
async function settleSimulated(ctx: Context) {
  const open = ctx.db.select({ id: positions.accountId }).from(positions).where(sql`${positions.closedAt} is null`);
  await each(await select(ctx, and(eq(accounts.status, 'active'), eq(accounts.platform, 'simulateur'), inArray(accounts.id, open)), 5000), (id) =>
    ctx.db.transaction(async (tx) => {
      const l = await lockAccount(tx, id);
      if (l?.a.status === 'active') await settle(tx, ctx, l);
    }),
  );
}

/** Ouvertures prévues, fins d'essai et inactivité. */
async function accountDates(ctx: Context) {
  const close = (reason: string, blockedByPosition = false) => (id: string) =>
    ctx.db.transaction(async (tx) => {
      const l = await lockAccount(tx, id);
      if (l?.a.status !== 'active') return;
      if (blockedByPosition && (await openPositions(tx, id)).length) return;
      if (l.a.platform === 'simulateur') await liquidate(tx, ctx, l, reason);
      if (l.a.status === 'active') await endAccount(tx, ctx.config, l, { closed: reason });
    });
  await each(await select(ctx, and(eq(accounts.status, 'pending'), eq(accounts.statusReason, 'delai_retractation'), lte(accounts.startsAt, sql`now()`))), (id) =>
    ctx.db.transaction(async (tx) => {
      const l = await lockAccount(tx, id);
      if (l) await advance(tx, ctx.config, l.a, l.r);
    }),
  );
  const trial = and(eq(accounts.status, 'active'), eq(accounts.kind, 'trial'));
  await each(await select(ctx, and(trial, lte(accounts.expiresAt, sql`now()`))), close('duree_terminee'));
  await each(await select(ctx, and(trial, sql`${accounts.firstTradeAt} is null and ${accounts.startsAt} <= now() - make_interval(days => ${TRIAL.idleDays})`)), close('inactivite'));

  const sold = and(eq(accounts.status, 'active'), inArray(accounts.kind, ['challenge', 'rewarded']));
  const last = sql`coalesce(${accounts.lastTradeAt}, ${accounts.startsAt})`;
  const warned = sql`exists (select 1 from account_events e where e.account_id = ${accounts.id} and e.kind = 'inactivite_prevenue' and e.at > ${last}`;
  await each(await select(ctx, and(sold, sql`${last} <= now() - make_interval(days => ${INACTIVE_DAYS - WARN_BEFORE_DAYS})`, sql`not ${warned})`)), (id) =>
    ctx.db.transaction(async (tx) => {
      const l = await lockAccount(tx, id);
      if (l?.a.status !== 'active' || (await openPositions(tx, id)).length) return;
      const [u] = await tx.select({ email: users.email }).from(users).where(eq(users.id, l.a.userId));
      await accountEvent(tx, id, 'inactivite_prevenue', { jours: WARN_BEFORE_DAYS });
      await notify(tx, l.a.userId, 'Compte inactif', `Sans nouvelle position, il sera fermé dans ${WARN_BEFORE_DAYS} jours.`, `#/compte/${id}`);
      await sendMail(tx, ctx.config, { userId: l.a.userId, email: u!.email }, 'inactivity', { label: accountLabel(l.a, l.r), days: WARN_BEFORE_DAYS, id });
    }),
  );
  // Jamais fermé sans avoir été prévenu au moins 7 jours avant, même après une panne du worker.
  await each(await select(ctx, and(sold, sql`${last} <= now() - make_interval(days => ${INACTIVE_DAYS})`, sql`${warned} and e.at <= now() - make_interval(days => ${WARN_BEFORE_DAYS}))`)), close('inactivite', true));
}

async function expireOrders(ctx: Context) {
  const rows = await ctx.db.select({ id: orders.id }).from(orders).where(sql`(${orders.status} = 'awaiting_payment' and ${orders.expiresAt} < now() - interval '10 minutes') or (${orders.status} = 'draft' and ${orders.createdAt} < now() - interval '7 days')`).limit(500);
  await each(rows, async (id) => {
    const open = await ctx.db.transaction(async (tx) => {
      const [o] = await tx.select({ id: orders.id }).from(orders).where(and(eq(orders.id, id), inArray(orders.status, ['draft', 'awaiting_payment']))).for('update');
      if (!o) return [];
      await audit(tx, null, { action: 'order.expired', target: ['order', id] });
      return dropOrder(tx, id, 'expired');
    });
    for (const p of open) if (p.checkoutId) await providerNamed(ctx.payments, p.provider)?.expireCheckout(p.checkoutId).catch(() => undefined);
  });
}

/** Durées de conservation. Le journal, les comptes et les factures ne sont jamais effacés ici. */
async function cleanup(ctx: Context) {
  await ctx.db.delete(sessions).where(sql`${sessions.expiresAt} < now() - interval '30 days'`);
  await ctx.db.delete(emailTokens).where(sql`${emailTokens.expiresAt} < now() - interval '7 days'`);
  await ctx.db.delete(emails).where(and(isNotNull(emails.sentAt), sql`${emails.sentAt} < now() - interval '90 days'`));
  await ctx.db.delete(notifications).where(sql`${notifications.createdAt} < now() - interval '365 days'`);
  await ctx.db.execute(sql`update audit_logs set ip = null where ip is not null and at < now() - interval '12 months'`);
  await ctx.db.delete(pageViews).where(sql`${pageViews.day} < current_date - 400`);
}

/** Cherche ce qui est bloqué. L'alerte se ferme seule quand le problème disparaît. */
async function monitor(ctx: Context) {
  const { rows } = await ctx.db.execute<{ mails: number; sync: number; refunds: number; pending: number; unsaved: boolean }>(sql`select
    (select count(*)::int from ${emails} where status = 'failed' and created_at > now() - interval '1 day') as mails,
    (select count(*)::int from ${accounts} where status = 'active' and sync_failures >= 5) as sync,
    (select count(*)::int from ${refunds} where status = 'processing' and updated_at < now() - interval '1 day') as refunds,
    (select count(*)::int from ${emails} where status = 'pending' and created_at < now() - interval '15 minutes') as pending,
    not exists (select 1 from ${jobRuns} where job = 'sauvegarde' and last_ok_at > now() - interval '26 hours') as unsaved`);
  const r = rows[0]!;
  await watch(ctx, 'emails-perdus', r.mails > 0, `${r.mails} e-mail(s) abandonné(s) depuis 24 heures.`);
  await watch(ctx, 'emails-en-retard', r.pending > 0, `${r.pending} e-mail(s) attendent depuis plus de 15 minutes.`);
  await watch(ctx, 'synchronisation', r.sync > 0, `${r.sync} compte(s) TradeLocker ne répondent plus.`);
  await watch(ctx, 'remboursements', r.refunds > 0, `${r.refunds} remboursement(s) sans réponse du prestataire depuis 24 heures.`);
  await watch(ctx, 'sauvegarde', r.unsaved && ctx.config.NODE_ENV === 'production', 'Aucune sauvegarde réussie depuis 26 heures.');
}
async function watch(ctx: Context, key: string, bad: boolean, message: string) {
  if (bad) await alert(ctx.db, ctx.config, key, message);
  else await ctx.db.update(alerts).set({ resolvedAt: sql`now()` }).where(and(eq(alerts.key, key), sql`${alerts.resolvedAt} is null`));
}

export interface Job { name: string; everySeconds: number; run(ctx: Context): Promise<unknown> }
export const jobs: Job[] = [
  { name: 'emails', everySeconds: 10, run: (ctx) => deliverMails(ctx.db, createMailer(ctx.config)) },
  { name: 'simulateur', everySeconds: 20, run: settleSimulated },
  { name: 'tradelocker', everySeconds: 30, run: syncTradeLocker },
  { name: 'comptes', everySeconds: 60, run: accountDates },
  { name: 'commandes', everySeconds: 60, run: expireOrders },
  { name: 'concours', everySeconds: 60, run: runContests },
  { name: 'avantages', everySeconds: 300, run: async (ctx) => (await grantReferralVouchers(ctx.db), await updateVip(ctx)) },
  { name: 'agents', everySeconds: 300, run: runAgents },
  { name: 'nettoyage', everySeconds: 86_400, run: cleanup },
  { name: 'surveillance', everySeconds: 60, run: monitor },
];

/** Lance une tâche et garde le résultat. Trois échecs de suite ouvrent une alerte. */
export async function runJob(ctx: Context, job: Job): Promise<Error | null> {
  const key = `tache:${job.name}`;
  try {
    await job.run(ctx);
    await ctx.db.insert(jobRuns).values({ job: job.name, lastOkAt: sql`now()` }).onConflictDoUpdate({ target: jobRuns.job, set: { lastOkAt: sql`now()`, failures: 0 } });
    await watch(ctx, key, false, '');
    return null;
  } catch (e) {
    const error = e instanceof Error ? e : new Error(String(e));
    const lastError = error.message.split('\n')[0]!.slice(0, 300);
    const [r] = await ctx.db.insert(jobRuns).values({ job: job.name, lastErrorAt: sql`now()`, lastError, failures: 1 }).onConflictDoUpdate({ target: jobRuns.job, set: { lastErrorAt: sql`now()`, lastError, failures: sql`${jobRuns.failures} + 1` } }).returning();
    if (r!.failures >= 3) await alert(ctx.db, ctx.config, key, `La tâche ${job.name} échoue depuis ${r!.failures} passages.`);
    return error;
  }
}

/** Vrai si le worker a fini une surveillance depuis moins de cinq minutes. */
export async function workerAlive(ctx: Context) {
  const [r] = await ctx.db.select({ ok: sql<boolean>`${jobRuns.lastOkAt} > now() - interval '5 minutes'` }).from(jobRuns).where(eq(jobRuns.job, 'surveillance'));
  return r?.ok ?? false;
}
