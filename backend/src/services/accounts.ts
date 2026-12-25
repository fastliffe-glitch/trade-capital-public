import { and, asc, eq, gte, isNull, sql } from 'drizzle-orm';
import { randomInt } from 'node:crypto';
import { audit } from '../audit.js';
import type { Config } from '../config.js';
import type { Executor } from '../db/client.js';
import { accountDays, accountEvents, accountRules, orders, positions, simulatedAccounts as accounts, users } from '../db/schema.js';
import { AppError } from '../errors.js';
import { notify, sendMail } from '../mail/outbox.js';
import { usd } from '../mail/templates.js';
import { Ledger, type Breach } from '../trading/rules.js';
import { parisDay } from '../trading/time.js';

export type Account = typeof accounts.$inferSelect;
export type RulesRow = typeof accountRules.$inferSelect;
export type Platform = 'simulateur' | 'tradelocker';
export interface Loaded {
  a: Account;
  r: RulesRow;
  ledger: Ledger;
}

export const platformNames: Record<Platform, string> = { simulateur: 'Simulateur Trade Capital', tradelocker: 'TradeLocker (démonstration)' };
export const breachNames: Record<Breach, string> = { perte_totale: 'perte maximale totale', perte_jour: 'perte maximale du jour' };
const waitingTexts: Record<string, string> = {
  attente_identite: 'Votre identité doit être vérifiée avant l’ouverture du compte.',
  attente_validation: 'Notre équipe contrôle votre parcours avant d’ouvrir le compte récompensé.',
  delai_retractation: 'Le compte s’ouvrira à la fin des 14 jours de rétractation, comme vous l’avez choisi.',
  attente_plateforme: 'Le compte est en cours de création sur la plateforme de trading.',
};
const closedTexts: Record<string, string> = {
  duree_terminee: 'La durée du compte est terminée.',
  inactivite: 'Aucune position n’a été ouverte pendant la durée prévue par les règles.',
  plafond_atteint: 'Vous avez reçu le total maximal prévu pour ce compte. Bravo.',
  rembourse: 'La commande a été remboursée.',
  admin: 'Le compte a été fermé par notre équipe. Le support peut vous donner la raison.',
};

const kinds = { trial: 'Essai gratuit', challenge: 'Challenge', rewarded: 'Compte récompensé', contest: 'Concours' } as const;
export const accountLabel = (a: Pick<Account, 'kind' | 'phase' | 'sizeCents'>, r: Pick<RulesRow, 'name' | 'targetsBps'>) =>
  `${kinds[a.kind]} ${r.name}${a.kind === 'challenge' && r.targetsBps.length > 1 ? `, phase ${a.phase}` : ''}, compte simulé de ${usd(a.sizeCents)}`;

export const accountEvent = (db: Executor, accountId: string, kind: string, data: Record<string, string | number | boolean | null> = {}, at = Date.now()) => db.insert(accountEvents).values({ accountId, kind, data, at: new Date(at) });

export async function lockAccount(tx: Executor, id: string, userId?: string): Promise<Loaded | null> {
  const [row] = await tx
    .select({ a: accounts, r: accountRules })
    .from(accounts)
    .innerJoin(accountRules, eq(accountRules.id, accounts.rulesId))
    .where(and(eq(accounts.id, id), userId ? eq(accounts.userId, userId) : undefined))
    .for('update', { of: accounts });
  if (!row) return null;
  return { ...row, ledger: await loadLedger(tx, row.a, row.r) };
}

export async function loadLedger(db: Executor, a: Account, r: RulesRow) {
  const days = await db.select({ day: accountDays.day, startCents: accountDays.startCents, pnlCents: accountDays.pnlCents, opened: accountDays.opened }).from(accountDays).where(and(eq(accountDays.accountId, a.id), gte(accountDays.day, a.periodStart))).orderBy(asc(accountDays.day));
  if (!days.length) days.push({ day: a.day, startCents: a.dayStartCents, pnlCents: 0, opened: 0 });
  return new Ledger({ sizeCents: a.sizeCents, dailyLossBps: r.dailyLossBps, maxLossBps: r.maxLossBps, trail: r.trail, targetCents: a.targetCents, minTradingDays: a.minTradingDays, bestDayBps: r.bestDayBps }, a.balanceCents, a.dayStartCents, a.peakCents, days, a.lowestEquityCents);
}

export async function saveLedger(tx: Executor, { a, ledger }: Loaded, equityCents: number, evaluatedAt: number, extra: Partial<typeof accounts.$inferInsert> = {}) {
  // Les jours déjà clos ne changent plus : seuls ceux touchés depuis le dernier contrôle sont écrits.
  for (const d of ledger.days.filter((x) => x.day >= a.day))
    await tx.insert(accountDays).values({ accountId: a.id, ...d }).onConflictDoUpdate({ target: [accountDays.accountId, accountDays.day], set: { startCents: d.startCents, pnlCents: d.pnlCents, opened: d.opened } });
  const [saved] = await tx
    .update(accounts)
    .set({ balanceCents: ledger.balance, equityCents, dayStartCents: ledger.dayStart, peakCents: ledger.peak, lowestEquityCents: ledger.lowest, day: ledger.today.day, evaluatedAt: new Date(evaluatedAt), updatedAt: sql`now()`, ...extra })
    .where(eq(accounts.id, a.id))
    .returning();
  Object.assign(a, saved);
}

interface NewAccount {
  userId: string;
  rules: RulesRow;
  kind: Account['kind'];
  phase?: number;
  sizeCents: number;
  platform: Platform;
  orderId?: string | null;
  parentId?: string;
  targetCents: number | null;
  minTradingDays: number;
  profitShareBps: number;
  payoutCapCents: number;
  startsAt?: Date | null;
  expiresAt?: Date;
}
const share = (cents: number, bps: number) => Math.round((cents * bps) / 10_000);

export async function insertAccount(tx: Executor, n: NewAccount): Promise<Account> {
  const { rules, ...rest } = n;
  const cents = n.sizeCents;
  const [a] = await tx.insert(accounts).values({ ...rest, rulesId: rules.id, status: 'pending', balanceCents: cents, equityCents: cents, lowestEquityCents: cents, dayStartCents: cents, peakCents: cents }).returning();
  await accountEvent(tx, a!.id, 'cree', { etape: accountLabel(a!, rules), plateforme: n.platform });
  return a!;
}

/**
 * Fait avancer un compte en attente jusqu'à son ouverture, ou dit ce qu'il attend encore.
 * Ordre : identité, contrôle de l'équipe, délai de rétractation, plateforme.
 */
export async function advance(tx: Executor, c: Config, a: Account, r: RulesRow, opts: { validated?: boolean } = {}): Promise<Account> {
  if (a.status !== 'pending') return a;
  const [u] = await tx.select({ email: users.email, identity: users.identityStatus }).from(users).where(eq(users.id, a.userId));
  const [order] = a.orderId ? await tx.select({ kind: orders.kind }).from(orders).where(eq(orders.id, a.orderId)) : [];
  const validated = opts.validated || (a.statusReason !== null && ['delai_retractation', 'attente_plateforme'].includes(a.statusReason));
  let reason: string | null = null;
  // En formule Instant, le compte ouvre dès la commande et l'identité est vérifiée avant le premier versement.
  const earned = a.kind === 'rewarded' && r.targetsBps.length > 0;
  if ((earned || order?.kind === 'welcome') && u!.identity !== 'verified') reason = 'attente_identite';
  else if (earned && !validated) reason = 'attente_validation';
  else if (a.startsAt && a.startsAt.getTime() > Date.now()) reason = 'delai_retractation';
  else if (a.platform === 'tradelocker' && !a.platformAccountId) reason = 'attente_plateforme';

  const label = accountLabel(a, r);
  if (reason) {
    if (reason === a.statusReason) return a;
    const [saved] = await tx.update(accounts).set({ statusReason: reason, updatedAt: sql`now()` }).where(eq(accounts.id, a.id)).returning();
    await accountEvent(tx, a.id, 'en_attente', { raison: reason });
    await notify(tx, a.userId, 'Compte en attente', waitingTexts[reason]!, `#/compte/${a.id}`);
    await sendMail(tx, c, { userId: a.userId, email: u!.email }, 'account_waiting', { label, reason: waitingTexts[reason]!, id: a.id });
    return saved!;
  }
  const now = new Date();
  const login = a.platformAccountId ?? `TC-${randomInt(10_000_000, 99_999_999)}`;
  const day = parisDay(now.getTime());
  const [saved] = await tx.update(accounts).set({ status: 'active', statusReason: null, platformAccountId: login, day, periodStart: day, evaluatedAt: now, startsAt: now, updatedAt: now }).where(eq(accounts.id, a.id)).returning();
  await tx.insert(accountDays).values({ accountId: a.id, day, startCents: a.balanceCents }).onConflictDoNothing();
  await accountEvent(tx, a.id, 'ouvert', { plateforme: a.platform, numero: login });
  await notify(tx, a.userId, 'Votre compte est prêt', label, `#/compte/${a.id}`);
  await sendMail(tx, c, { userId: a.userId, email: u!.email }, 'account_ready', { label, platform: platformNames[a.platform as Platform], login, id: a.id });
  return saved!;
}

/** Réductions de part et de plafond selon le statut VIP. Voir site/config.js. */
export const vipTerms = [
  { shareBps: 8000, capBps: 200 },
  { shareBps: 9000, capBps: 400 },
  { shareBps: 9000, capBps: 600 },
] as const;

/** Crée l'étape suivante du parcours : phase de challenge, puis compte récompensé. */
export async function createStage(tx: Executor, c: Config, base: { userId: string; orderId: string; orderKind: 'standard' | 'welcome'; rules: RulesRow; sizeCents: number; capCents: number; platform: Platform; startsAt?: Date | null; parentId?: string }, stage: number) {
  const { rules: r, orderKind, capCents, ...rest } = base;
  const target = r.targetsBps[stage - 1];
  const [u] = await tx.select({ vip: users.vipLevel }).from(users).where(eq(users.id, base.userId));
  const vip = orderKind === 'standard' ? vipTerms[u!.vip as 0 | 1 | 2] : vipTerms[0];
  const a = await insertAccount(tx, {
    ...rest,
    rules: r,
    kind: target === undefined ? 'rewarded' : 'challenge',
    phase: target === undefined ? 1 : stage,
    targetCents: target === undefined ? null : share(base.sizeCents, target),
    minTradingDays: target === undefined ? 0 : r.minTradingDays,
    profitShareBps: Math.max(r.profitShareBps, vip.shareBps),
    payoutCapCents: orderKind === 'welcome' ? capCents : Math.max(capCents, share(base.sizeCents, vip.capBps)),
  });
  return advance(tx, c, a, r);
}

const contact = async (tx: Executor, userId: string) => (await tx.select({ email: users.email }).from(users).where(eq(users.id, userId)))[0]!.email;

/** Arrête un compte. Les positions doivent déjà être fermées par l'appelant. */
export async function endAccount(tx: Executor, c: Config, { a, r }: Loaded, result: { failed: Breach; data: Record<string, number | string> } | { closed: string } | { passed: true }, at = Date.now()) {
  const label = accountLabel(a, r);
  const to = { userId: a.userId, email: await contact(tx, a.userId) };
  const link = `#/compte/${a.id}`;
  const set = async (status: Account['status'], statusReason: string | null) => {
    await tx.update(accounts).set({ status, statusReason, closedAt: new Date(at), updatedAt: sql`now()` }).where(eq(accounts.id, a.id));
    Object.assign(a, { status, statusReason });
  };
  if ('failed' in result) {
    await set('failed', result.failed);
    await accountEvent(tx, a.id, 'violation', { regle: result.failed, ...result.data }, at);
    await notify(tx, a.userId, 'Limite de perte dépassée', `${label} : ${breachNames[result.failed]}.`, link);
    await sendMail(tx, c, to, 'account_failed', { label, rule: breachNames[result.failed], id: a.id });
  } else if ('closed' in result) {
    await set('closed', result.closed);
    await accountEvent(tx, a.id, 'ferme', { raison: result.closed }, at);
    const text = closedTexts[result.closed];
    if (text) {
      await notify(tx, a.userId, 'Compte terminé', `${label}. ${text}`, link);
      await sendMail(tx, c, to, 'account_closed', { label, reason: text, id: a.id });
    }
  } else {
    await set('passed', null);
    await accountEvent(tx, a.id, 'reussi', { solde: a.balanceCents / 100 }, at);
    let next = 'L’essai ne donne droit à aucun versement. Vous pouvez en lancer un autre ou choisir un challenge.';
    if (a.kind === 'challenge') {
      const [o] = await tx.select({ kind: orders.kind }).from(orders).where(eq(orders.id, a.orderId!));
      const stage = a.phase + 1;
      await createStage(tx, c, { userId: a.userId, orderId: a.orderId!, orderKind: o!.kind, rules: r, sizeCents: a.sizeCents, capCents: a.payoutCapCents, platform: a.platform as Platform, parentId: a.id }, stage);
      next = stage <= r.targetsBps.length ? `La phase ${stage} commence sur un nouveau compte.` : 'Votre compte récompensé est en préparation.';
    }
    await notify(tx, a.userId, 'Étape réussie', `${label}. ${next}`, link);
    await sendMail(tx, c, to, 'stage_passed', { label, next, id: a.id });
  }
  await audit(tx, null, { action: 'account.ended', target: ['simulated_account', a.id], metadata: { result: 'failed' in result ? result.failed : 'closed' in result ? result.closed : 'reussi' } });
}

/** Essai gratuit, mêmes étapes que chez FTMO : 14 jours, objectif et jours minimum réduits de moitié, un seul à la fois. */
export const TRIAL = { days: 14, idleDays: 7 };
export async function createTrial(tx: Executor, c: Config, userId: string, rules: RulesRow, sizeCents: number) {
  const target = rules.targetsBps[0];
  const a = await insertAccount(tx, {
    userId, rules, kind: 'trial', sizeCents, platform: 'simulateur',
    targetCents: target === undefined ? null : share(sizeCents, target / 2),
    minTradingDays: Math.ceil(rules.minTradingDays / 2),
    profitShareBps: rules.profitShareBps, payoutCapCents: share(sizeCents, rules.payoutCapBps),
    expiresAt: new Date(Date.now() + TRIAL.days * 86_400_000),
  });
  return advance(tx, c, a, rules);
}

export const openPositions = (db: Executor, accountId: string) => db.select().from(positions).where(and(eq(positions.accountId, accountId), isNull(positions.closedAt))).orderBy(asc(positions.openedAt));

/** Un essai demande une adresse vérifiée, comme une commande. */
export async function requireVerified(db: Executor, userId: string) {
  const [u] = await db.select().from(users).where(eq(users.id, userId));
  if (!u?.emailVerifiedAt) throw new AppError(403, 'email_non_verifie', 'Vérifiez d’abord votre adresse avec le lien reçu par e-mail.');
  return u;
}
