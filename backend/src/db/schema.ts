import { sql } from 'drizzle-orm';
import {
  bigint, bigserial, boolean, check, foreignKey, index, inet, integer, jsonb, pgEnum, pgTable, smallint, text, timestamp, unique, uniqueIndex, uuid,
} from 'drizzle-orm/pg-core';

// Règles communes : montants en centimes (entiers), pourcentages en points de base (100 = 1 %), dates avec fuseau.

const instant = (nom: string) => timestamp(nom, { withTimezone: true });
const cents = (nom: string) => bigint(nom, { mode: 'number' });

export const userStatus = pgEnum('user_status', ['active', 'suspended', 'closed']);
export const trailKind = pgEnum('trail_kind', ['none', 'end_of_day', 'live']);
export const offerKind = pgEnum('offer_kind', ['standard', 'welcome']);
export const accountKind = pgEnum('account_kind', ['trial', 'challenge', 'rewarded', 'contest']);
export const accountStatus = pgEnum('account_status', ['active', 'passed', 'failed', 'closed']);
export const orderStatus = pgEnum('order_status', ['draft', 'awaiting_payment', 'paid', 'cancelled', 'expired', 'refunded']);

export const roles = pgTable('roles', {
  key: text('key').primaryKey(),
  description: text('description').notNull(),
});

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    email: text('email').notNull(),
    passwordHash: text('password_hash').notNull(),
    displayName: text('display_name').notNull(),
    role: text('role').notNull().default('trader').references(() => roles.key),
    status: userStatus('status').notNull().default('active'),
    /** Reste vide : aucun e-mail n'est encore envoyé, donc aucune adresse n'est vérifiée. */
    emailVerifiedAt: instant('email_verified_at'),
    ageConfirmedAt: instant('age_confirmed_at').notNull(),
    createdAt: instant('created_at').notNull().defaultNow(),
    updatedAt: instant('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('users_email_key').on(sql`lower(${t.email})`),
    index('users_role_idx').on(t.role),
    index('users_created_idx').on(t.createdAt, t.id),
  ],
);

export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    /** Empreinte SHA-256 du jeton. Le jeton lui-même n'est jamais enregistré. */
    tokenHash: text('token_hash').notNull().unique(),
    createdAt: instant('created_at').notNull().defaultNow(),
    lastSeenAt: instant('last_seen_at').notNull().defaultNow(),
    expiresAt: instant('expires_at').notNull(),
    revokedAt: instant('revoked_at'),
    ip: inet('ip'),
    userAgent: text('user_agent'),
  },
  (t) => [index('sessions_user_idx').on(t.userId), index('sessions_expires_idx').on(t.expiresAt)],
);

/** Une ligne par version. Un compte garde les règles en vigueur le jour de sa création. */
export const accountRules = pgTable(
  'account_rules',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    formula: text('formula').notNull(),
    version: integer('version').notNull(),
    name: text('name').notNull(),
    targetsBps: integer('targets_bps').array().notNull(),
    dailyLossBps: integer('daily_loss_bps').notNull(),
    maxLossBps: integer('max_loss_bps').notNull(),
    trail: trailKind('trail').notNull(),
    minTradingDays: smallint('min_trading_days').notNull(),
    /** Vide : aucune règle du meilleur jour. */
    bestDayBps: integer('best_day_bps'),
    profitShareBps: integer('profit_share_bps').notNull(),
    payoutCapBps: integer('payout_cap_bps').notNull(),
    firstPayoutDays: smallint('first_payout_days').notNull(),
    active: boolean('active').notNull().default(true),
    createdAt: instant('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('account_rules_version_key').on(t.formula, t.version),
    uniqueIndex('account_rules_active_key').on(t.formula).where(sql`${t.active}`),
    check('account_rules_limits', sql`${t.dailyLossBps} between 1 and 10000 and ${t.maxLossBps} between 1 and 10000 and ${t.profitShareBps} between 0 and 10000 and ${t.payoutCapBps} between 1 and 10000`),
  ],
);

/** Tailles et prix. Un prix vide veut dire « Bientôt » : l'essai est possible, la commande non. */
export const offers = pgTable(
  'offers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    code: text('code').notNull(),
    kind: offerKind('kind').notNull(),
    rulesId: uuid('rules_id').notNull().references(() => accountRules.id),
    sizeCents: cents('size_cents').notNull(),
    priceCents: cents('price_cents'),
    currency: text('currency').notNull().default('EUR'),
    payoutCapCents: cents('payout_cap_cents').notNull(),
    active: boolean('active').notNull().default(true),
    createdAt: instant('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('offers_active_key').on(t.code).where(sql`${t.active}`),
    index('offers_rules_idx').on(t.rulesId),
    check('offers_amounts', sql`${t.sizeCents} > 0 and ${t.payoutCapCents} > 0 and (${t.priceCents} is null or ${t.priceCents} > 0)`),
  ],
);

/** Commandes d'achat. En Phase 1, l'API crée seulement des brouillons : aucun paiement n'existe. */
export const orders = pgTable(
  'orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull().references(() => users.id),
    offerId: uuid('offer_id').notNull().references(() => offers.id),
    kind: offerKind('kind').notNull(),
    status: orderStatus('status').notNull().default('draft'),
    /** Prix copié au moment de la commande : un changement de prix ne la touche pas. */
    amountCents: cents('amount_cents').notNull(),
    currency: text('currency').notNull(),
    paymentProvider: text('payment_provider'),
    paymentReference: text('payment_reference'),
    paidAt: instant('paid_at'),
    createdAt: instant('created_at').notNull().defaultNow(),
    updatedAt: instant('updated_at').notNull().defaultNow(),
  },
  (t) => [
    unique('orders_id_user_key').on(t.id, t.userId),
    index('orders_user_idx').on(t.userId, t.createdAt),
    index('orders_status_idx').on(t.status),
    uniqueIndex('orders_payment_key').on(t.paymentProvider, t.paymentReference),
    uniqueIndex('orders_welcome_once').on(t.userId).where(sql`${t.kind} = 'welcome' and ${t.status} not in ('cancelled', 'expired')`),
    check('orders_amount', sql`${t.amountCents} > 0`),
    check('orders_paid_proof', sql`${t.status} not in ('paid', 'refunded') or (${t.paymentProvider} is not null and ${t.paymentReference} is not null and ${t.paidAt} is not null)`),
  ],
);

export const simulatedAccounts = pgTable(
  'simulated_accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull().references(() => users.id),
    rulesId: uuid('rules_id').notNull().references(() => accountRules.id),
    orderId: uuid('order_id').unique(),
    kind: accountKind('kind').notNull(),
    status: accountStatus('status').notNull().default('active'),
    statusReason: text('status_reason'),
    phase: smallint('phase').notNull().default(1),
    sizeCents: cents('size_cents').notNull(),
    balanceCents: cents('balance_cents').notNull(),
    dayStartCents: cents('day_start_cents').notNull(),
    peakCents: cents('peak_cents').notNull(),
    /** Reste vide tant qu'aucune plateforme de trading n'est reliée. */
    platform: text('platform'),
    platformAccountId: text('platform_account_id'),
    createdAt: instant('created_at').notNull().defaultNow(),
    updatedAt: instant('updated_at').notNull().defaultNow(),
    closedAt: instant('closed_at'),
  },
  (t) => [
    index('accounts_user_idx').on(t.userId, t.createdAt),
    index('accounts_status_idx').on(t.status),
    index('accounts_rules_idx').on(t.rulesId),
    uniqueIndex('accounts_one_active_trial').on(t.userId).where(sql`${t.kind} = 'trial' and ${t.status} = 'active'`),
    uniqueIndex('accounts_platform_key').on(t.platform, t.platformAccountId),
    foreignKey({ name: 'accounts_order_owner_fk', columns: [t.orderId, t.userId], foreignColumns: [orders.id, orders.userId] }),
    check('accounts_size', sql`${t.sizeCents} > 0 and ${t.phase} >= 1`),
    check('accounts_challenge_order', sql`${t.kind} <> 'challenge' or ${t.orderId} is not null`),
  ],
);

/** Journal en ajout seul : un déclencheur de la base refuse toute modification. */
export const auditLogs = pgTable(
  'audit_logs',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    at: instant('at').notNull().defaultNow(),
    actorId: uuid('actor_id').references(() => users.id),
    actorRole: text('actor_role'),
    action: text('action').notNull(),
    targetType: text('target_type'),
    targetId: text('target_id'),
    success: boolean('success').notNull(),
    ip: inet('ip'),
    requestId: text('request_id'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
  },
  (t) => [
    index('audit_at_idx').on(t.at),
    index('audit_actor_idx').on(t.actorId, t.id),
    index('audit_action_idx').on(t.action, t.id),
    index('audit_target_idx').on(t.targetType, t.targetId),
  ],
);
