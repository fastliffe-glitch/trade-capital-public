import { eq, sql } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import { audit } from '../audit.js';
import type { Context } from '../context.js';
import type { Executor } from '../db/client.js';
import { payoutRequests, users } from '../db/schema.js';
import { AppError, notFound, uniqueViolation } from '../errors.js';
import { notify, sendMail } from '../mail/outbox.js';
import { settle } from '../trading/simulator.js';
import { accountEvent, endAccount, lockAccount, openPositions, saveLedger, type Loaded } from './accounts.js';

const DAY = 86_400_000;

/** Dit si un versement est possible maintenant et, sinon, la première règle qui l'empêche. */
export function payoutQuote({ a, r, ledger }: Loaded, openCount: number, person: { identity: string; method: string | null }) {
  const gain = a.balanceCents - a.sizeCents;
  const amount = Math.max(0, Math.min(Math.floor((gain * a.profitShareBps) / 10_000), a.payoutCapCents - a.paidOutCents));
  const from = a.firstTradeAt && new Date(a.firstTradeAt.getTime() + r.firstPayoutDays * DAY);
  let blocker: string | null = null;
  if (a.kind !== 'rewarded') blocker = 'Seul un compte récompensé donne droit à un versement.';
  else if (a.status !== 'active') blocker = 'Ce compte n’est pas actif.';
  else if (openCount) blocker = 'Fermez d’abord toutes vos positions.';
  else if (gain <= 0 || amount <= 0) blocker = 'Il n’y a pas de gain à verser.';
  else if (!from || from.getTime() > Date.now()) blocker = 'Le premier versement est possible 14 jours après votre première position.';
  else if (!ledger.consistent) blocker = 'La règle du meilleur jour n’est pas encore respectée. Vous pouvez continuer à trader.';
  else if (person.identity !== 'verified') blocker = 'Votre identité doit être vérifiée.';
  else if (!person.method) blocker = 'Choisissez d’abord où recevoir vos versements.';
  return { gainCents: Math.max(0, gain), amountCents: amount, availableFrom: from, blocker };
}

export async function requestPayout(tx: Executor, ctx: Context, req: FastifyRequest, userId: string, accountId: string) {
  const loaded = await lockAccount(tx, accountId, userId);
  if (!loaded) throw notFound();
  const open = loaded.a.status === 'active' ? await settle(tx, ctx, loaded) : await openPositions(tx, accountId);
  const [u] = await tx.select({ email: users.email, identity: users.identityStatus, method: users.payoutMethod }).from(users).where(eq(users.id, userId));
  const q = payoutQuote(loaded, open.length, u!);
  if (q.blocker) throw new AppError(409, 'versement_impossible', q.blocker);
  try {
    const [p] = await tx.insert(payoutRequests).values({ accountId, userId, gainCents: q.gainCents, amountCents: q.amountCents, destination: u!.method }).returning();
    await accountEvent(tx, accountId, 'versement_demande', { montant: q.amountCents / 100 });
    await audit(tx, req, { action: 'payout.requested', target: ['payout', p!.id], metadata: { amountCents: q.amountCents } });
    await sendMail(tx, ctx.config, { userId, email: u!.email }, 'payout_requested', { amountCents: q.amountCents });
    return p!;
  } catch (e) {
    if (uniqueViolation(e) === 'payouts_one_open') throw new AppError(409, 'versement_en_cours', 'Une demande est déjà en cours pour ce compte.');
    throw e;
  }
}

/** approuver, puis marquer payé avec la référence du virement. Aucun virement n'est lancé par le code. */
export async function reviewPayout(ctx: Context, req: FastifyRequest, id: string, by: string, decision: { action: 'approve' } | { action: 'reject'; note: string } | { action: 'pay'; reference: string }) {
  await ctx.db.transaction(async (tx) => {
    const [found] = await tx.select({ accountId: payoutRequests.accountId }).from(payoutRequests).where(eq(payoutRequests.id, id));
    if (!found) throw notFound();
    // Le compte est verrouillé avant la demande, comme dans requestPayout : pas de blocage croisé.
    const loaded = (await lockAccount(tx, found.accountId))!;
    const [p] = await tx.select().from(payoutRequests).where(eq(payoutRequests.id, id)).for('update');
    if (p!.userId === by) throw new AppError(409, 'propre_demande', 'Vous ne pouvez pas traiter votre propre demande.');
    const { a, ledger } = loaded;
    const from = decision.action === 'pay' ? ['approved'] : decision.action === 'reject' ? ['requested', 'approved'] : ['requested'];
    if (!from.includes(p!.status)) throw new AppError(409, 'etape_invalide', 'Cette demande n’est pas à cette étape.');
    const [u] = await tx.select({ email: users.email }).from(users).where(eq(users.id, p!.userId));
    let result = 'accepté, paiement en préparation';
    if (decision.action === 'approve') await tx.update(payoutRequests).set({ status: 'approved', reviewedBy: by, updatedAt: sql`now()` }).where(eq(payoutRequests.id, id));
    else if (decision.action === 'reject') {
      result = 'refusé';
      await tx.update(payoutRequests).set({ status: 'rejected', reviewedBy: by, note: decision.note, updatedAt: sql`now()` }).where(eq(payoutRequests.id, id));
    } else {
      result = 'payé';
      if (a.platform === 'tradelocker' && a.balanceCents > a.sizeCents) throw new AppError(409, 'retrait_a_faire', 'Retirez d’abord le gain du compte sur TradeLocker, puis attendez la prochaine synchronisation.');
      await tx.update(payoutRequests).set({ status: 'paid', reviewedBy: by, paidReference: decision.reference, updatedAt: sql`now()` }).where(eq(payoutRequests.id, id));
      // Le gain payé quitte le compte et une nouvelle période commence. La limite suiveuse ne baisse pas.
      const size = a.platform === 'tradelocker' ? a.balanceCents : a.sizeCents;
      ledger.balance = size;
      ledger.dayStart = size;
      ledger.days = [{ day: ledger.today.day, startCents: size, pnlCents: 0, opened: 0 }];
      const paidOutCents = a.paidOutCents + p!.amountCents;
      await saveLedger(tx, loaded, size, a.evaluatedAt.getTime(), { paidOutCents, periodStart: ledger.today.day });
      await accountEvent(tx, a.id, 'versement_paye', { montant: p!.amountCents / 100, total: paidOutCents / 100 });
      if (paidOutCents >= a.payoutCapCents && a.status === 'active') await endAccount(tx, ctx.config, loaded, { closed: 'plafond_atteint' });
    }
    await audit(tx, req, { action: decision.action === 'approve' ? 'payout.approved' : decision.action === 'reject' ? 'payout.rejected' : 'payout.paid', target: ['payout', id], metadata: { amountCents: p!.amountCents } });
    await notify(tx, p!.userId, `Versement ${result}`, `Demande de ${(p!.amountCents / 100).toLocaleString('fr-FR')} $.`, '#/versements');
    await sendMail(tx, ctx.config, { userId: p!.userId, email: u!.email }, 'payout_reviewed', { amountCents: p!.amountCents, result });
  });
}
