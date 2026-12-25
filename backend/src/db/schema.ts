import { sql } from 'drizzle-orm';
import {
  bigint, bigserial, boolean, check, date, doublePrecision, foreignKey, index, inet, integer, jsonb, pgEnum, pgTable, primaryKey, smallint, text, timestamp, unique, uniqueIndex, uuid,
} from 'drizzle-orm/pg-core';

// Règles communes : montants en centimes (entiers), pourcentages en points de base (100 = 1 %), dates avec fuseau.

const instant = (nom: string) => timestamp(nom, { withTimezone: true });
const cents = (nom: string) => bigint(nom, { mode: 'number' });

export const userStatus = pgEnum('user_status', ['active', 'suspended', 'closed']);
export const trailKind = pgEnum('trail_kind', ['none', 'end_of_day', 'live']);
export const offerKind = pgEnum('offer_kind', ['standard', 'welcome']);
export const accountKind = pgEnum('account_kind', ['trial', 'challenge', 'rewarded', 'contest']);
export const accountStatus = pgEnum('account_status', ['active', 'passed', 'failed', 'closed', 'pending']);
export const orderStatus = pgEnum('order_status', ['draft', 'awaiting_payment', 'paid', 'cancelled', 'expired', 'refunded']);

export const identityStatus = pgEnum('identity_status', ['none', 'pending', 'verified', 'rejected']);
export const paymentMethod = pgEnum('payment_method', ['carte', 'paypal', 'crypto']);
export const paymentStatus = pgEnum('payment_status', ['created', 'succeeded', 'failed', 'expired', 'refunded']);
export const refundStatus = pgEnum('refund_status', ['requested', 'processing', 'succeeded', 'failed', 'rejected']);
export const payoutStatus = pgEnum('payout_status', ['requested', 'approved', 'rejected', 'paid']);
export const emailStatus = pgEnum('email_status', ['pending', 'sent', 'failed']);
export const ticketStatus = pgEnum('ticket_status', ['open', 'answered', 'closed']);
export const contestStatus = pgEnum('contest_status', ['planned', 'open', 'ended', 'awarded']);
export const agentActionStatus = pgEnum('agent_action_status', ['done', 'refused', 'awaiting_approval', 'approved', 'rejected']);

export interface Billing {
  firstName: string;
  lastName: string;
  address: string;
  postalCode: string;
  city: string;
  country: string;
}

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
    /** Rempli quand la personne ouvre le lien reçu par e-mail. */
    emailVerifiedAt: instant('email_verified_at'),
    ageConfirmedAt: instant('age_confirmed_at').notNull(),
    country: text('country'),
    marketingConsentAt: instant('marketing_consent_at'),
    referralCode: text('referral_code').notNull().unique().default(sql`upper(substr(md5(gen_random_uuid()::text), 1, 8))`),
    identityStatus: identityStatus('identity_status').notNull().default('none'),
    identityCheckedAt: instant('identity_checked_at'),
    /** 0 Trader, 1 VIP, 2 VIP Elite. Recalculé par le serveur. */
    vipLevel: smallint('vip_level').notNull().default(0),
    vipSince: instant('vip_since'),
    /** Blocage des achats demandé par la personne elle-même. */
    purchasesBlockedUntil: instant('purchases_blocked_until'),
    /** Clé de double authentification, chiffrée avec APP_SECRETS. */
    totpSecret: text('totp_secret'),
    totpEnabledAt: instant('totp_enabled_at'),
    totpLastStep: bigint('totp_last_step', { mode: 'number' }),
    /** Où verser ses gains, chiffré avec APP_SECRETS : adresse crypto ou IBAN. */
    payoutMethod: text('payout_method'),
    /** Rempli quand la personne supprime son compte. Ses données personnelles sont alors effacées de cette ligne. */
    deletedAt: instant('deleted_at'),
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
    /** Prix appliqué après les premières ventes au prix de lancement. */
    nextPriceCents: cents('next_price_cents'),
    /** Nombre de ventes au prix normal à partir duquel ce prix suivant s'applique. */
    nextPriceAfter: integer('next_price_after'),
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

/** Commandes d'achat : brouillon, puis attente du paiement, puis payée seulement après une notification signée. */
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
    /** Prix avant réduction. amount_cents est le prix réellement demandé. */
    listPriceCents: cents('list_price_cents'),
    discount: text('discount'),
    referrerId: uuid('referrer_id').references(() => users.id),
    platform: text('platform'),
    billing: jsonb('billing').$type<Billing>(),
    termsVersion: text('terms_version'),
    termsAcceptedAt: instant('terms_accepted_at'),
    /** Demande de commencer avant la fin des 14 jours de rétractation. */
    earlyStartAt: instant('early_start_at'),
    expiresAt: instant('expires_at'),
    createdAt: instant('created_at').notNull().defaultNow(),
    updatedAt: instant('updated_at').notNull().defaultNow(),
  },
  (t) => [
    unique('orders_id_user_key').on(t.id, t.userId),
    index('orders_user_idx').on(t.userId, t.createdAt),
    index('orders_status_idx').on(t.status),
    uniqueIndex('orders_payment_key').on(t.paymentProvider, t.paymentReference),
    uniqueIndex('orders_welcome_once').on(t.userId).where(sql`${t.kind} = 'welcome' and ${t.status} not in ('cancelled', 'expired')`),
    check('orders_amount', sql`${t.amountCents} >= 0`),
    check('orders_paid_proof', sql`${t.status} not in ('paid', 'refunded') or (${t.paymentProvider} is not null and ${t.paymentReference} is not null and ${t.paidAt} is not null)`),
  ],
);

export const simulatedAccounts = pgTable(
  'simulated_accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull().references(() => users.id),
    rulesId: uuid('rules_id').notNull().references(() => accountRules.id),
    orderId: uuid('order_id'),
    /** Étape précédente du même parcours. */
    parentId: uuid('parent_id'),
    kind: accountKind('kind').notNull(),
    status: accountStatus('status').notNull().default('active'),
    statusReason: text('status_reason'),
    phase: smallint('phase').notNull().default(1),
    sizeCents: cents('size_cents').notNull(),
    balanceCents: cents('balance_cents').notNull(),
    equityCents: cents('equity_cents').notNull(),
    /** Plus basse valeur observée, positions ouvertes comprises. */
    lowestEquityCents: cents('lowest_equity_cents').notNull(),
    dayStartCents: cents('day_start_cents').notNull(),
    /** Jour de trading en cours, heure de Paris. */
    day: date('day').notNull().default(sql`(now() at time zone 'Europe/Paris')::date`),
    /** Vide : aucun objectif de gain. */
    targetCents: cents('target_cents'),
    minTradingDays: smallint('min_trading_days').notNull().default(0),
    profitShareBps: integer('profit_share_bps').notNull(),
    payoutCapCents: cents('payout_cap_cents').notNull(),
    paidOutCents: cents('paid_out_cents').notNull().default(0),
    /** Début de la période en cours : remis au jour du dernier versement. */
    periodStart: date('period_start').notNull().default(sql`(now() at time zone 'Europe/Paris')::date`),
    firstTradeAt: instant('first_trade_at'),
    lastTradeAt: instant('last_trade_at'),
    /** Dernier instant contrôlé par le moteur de règles. */
    evaluatedAt: instant('evaluated_at').notNull().defaultNow(),
    startsAt: instant('starts_at'),
    expiresAt: instant('expires_at'),
    peakCents: cents('peak_cents').notNull(),
    /** simulateur : marché fictif interne. tradelocker : plateforme externe. */
    platform: text('platform'),
    platformAccountId: text('platform_account_id'),
    platformMeta: jsonb('platform_meta').$type<{ accNum?: number; server?: string; stopped?: boolean }>(),
    syncedAt: instant('synced_at'),
    syncError: text('sync_error'),
    syncFailures: integer('sync_failures').notNull().default(0),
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
    unique('accounts_order_stage_key').on(t.orderId, t.kind, t.phase),
    foreignKey({ name: 'accounts_order_owner_fk', columns: [t.orderId, t.userId], foreignColumns: [orders.id, orders.userId] }),
    check('accounts_payout_cap', sql`${t.paidOutCents} between 0 and ${t.payoutCapCents}`),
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

export const emailTokens = pgTable(
  'email_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    /** Empreinte SHA-256. Le lien complet n'existe que dans l'e-mail. */
    tokenHash: text('token_hash').notNull().unique(),
    /** Nouvelle adresse demandée, seulement pour change_email. */
    newEmail: text('new_email'),
    expiresAt: instant('expires_at').notNull(),
    usedAt: instant('used_at'),
    createdAt: instant('created_at').notNull().defaultNow(),
  },
  (t) => [index('email_tokens_user_idx').on(t.userId, t.kind)],
);

/** Codes de secours de la double authentification. Chacun sert une seule fois. */
export const backupCodes = pgTable(
  'backup_codes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    codeHash: text('code_hash').notNull(),
    usedAt: instant('used_at'),
  },
  (t) => [uniqueIndex('backup_codes_key').on(t.userId, t.codeHash)],
);

/** File d'envoi. Le contenu est effacé dès que l'e-mail est parti, car il peut contenir un lien secret. */
export const emails = pgTable(
  'emails',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    recipient: text('recipient').notNull(),
    template: text('template').notNull(),
    subject: text('subject').notNull(),
    body: jsonb('body').$type<{ text: string; html: string }>(),
    status: emailStatus('status').notNull().default('pending'),
    attempts: smallint('attempts').notNull().default(0),
    nextAttemptAt: instant('next_attempt_at').notNull().defaultNow(),
    lastError: text('last_error'),
    dedupeKey: text('dedupe_key').unique(),
    createdAt: instant('created_at').notNull().defaultNow(),
    sentAt: instant('sent_at'),
  },
  (t) => [index('emails_pending_idx').on(t.nextAttemptAt).where(sql`${t.status} = 'pending'`)],
);

export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    body: text('body').notNull(),
    link: text('link'),
    readAt: instant('read_at'),
    createdAt: instant('created_at').notNull().defaultNow(),
  },
  (t) => [index('notifications_user_idx').on(t.userId, t.createdAt)],
);

export const payments = pgTable(
  'payments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id').notNull().references(() => orders.id),
    provider: text('provider').notNull(),
    method: paymentMethod('method').notNull().default('carte'),
    checkoutId: text('checkout_id'),
    reference: text('reference'),
    url: text('url'),
    status: paymentStatus('status').notNull().default('created'),
    amountCents: cents('amount_cents').notNull(),
    refundedCents: cents('refunded_cents').notNull().default(0),
    currency: text('currency').notNull(),
    /** Toujours faux aujourd'hui : l'API refuse un paiement réel. */
    live: boolean('live').notNull().default(false),
    error: text('error'),
    createdAt: instant('created_at').notNull().defaultNow(),
    updatedAt: instant('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('payments_order_idx').on(t.orderId),
    uniqueIndex('payments_checkout_key').on(t.provider, t.checkoutId),
    uniqueIndex('payments_one_open').on(t.orderId).where(sql`${t.status} = 'created'`),
    check('payments_refund_max', sql`${t.refundedCents} between 0 and ${t.amountCents}`),
  ],
);

/** Notifications reçues du prestataire. La clé unique empêche de traiter deux fois la même. */
export const paymentEvents = pgTable(
  'payment_events',
  {
    provider: text('provider').notNull(),
    eventId: text('event_id').notNull(),
    type: text('type').notNull(),
    outcome: text('outcome').notNull(),
    receivedAt: instant('received_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.provider, t.eventId] })],
);

export const refunds = pgTable(
  'refunds',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id').notNull().references(() => orders.id),
    paymentId: uuid('payment_id').references(() => payments.id),
    amountCents: cents('amount_cents').notNull(),
    reason: text('reason').notNull(),
    status: refundStatus('status').notNull().default('requested'),
    providerReference: text('provider_reference'),
    requestedBy: uuid('requested_by').references(() => users.id),
    reviewedBy: uuid('reviewed_by').references(() => users.id),
    createdAt: instant('created_at').notNull().defaultNow(),
    updatedAt: instant('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('refunds_order_idx').on(t.orderId),
    uniqueIndex('refunds_one_open').on(t.orderId).where(sql`${t.status} in ('requested', 'processing')`),
    check('refunds_amount', sql`${t.amountCents} > 0`),
  ],
);

export const invoiceCounters = pgTable('invoice_counters', { series: text('series').primaryKey(), last: integer('last').notNull() });

export interface InvoiceData {
  seller: { name: string; address: string; id: string; vat: string };
  buyer: Billing;
  label: string;
  provider: string;
  reference: string;
}
export const invoices = pgTable(
  'invoices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    number: text('number').notNull().unique(),
    kind: text('kind').notNull(),
    orderId: uuid('order_id').notNull().references(() => orders.id),
    refundId: uuid('refund_id').unique().references(() => refunds.id),
    amountCents: cents('amount_cents').notNull(),
    currency: text('currency').notNull(),
    test: boolean('test').notNull(),
    data: jsonb('data').$type<InvoiceData>().notNull(),
    issuedAt: instant('issued_at').notNull().defaultNow(),
  },
  (t) => [index('invoices_order_idx').on(t.orderId), uniqueIndex('invoices_one_per_order').on(t.orderId).where(sql`${t.kind} = 'invoice'`)],
);

/** Réductions gagnées : parrainage, concours, VIP. 10000 = challenge offert. */
export const vouchers = pgTable(
  'vouchers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull().references(() => users.id),
    reason: text('reason').notNull(),
    percentBps: integer('percent_bps').notNull(),
    /** Vide : valable sur toute offre au prix normal. */
    offerCode: text('offer_code'),
    /** Évite de donner deux fois le même avantage. */
    sourceKey: text('source_key').notNull().unique(),
    usedOrderId: uuid('used_order_id').unique().references(() => orders.id),
    revokedAt: instant('revoked_at'),
    expiresAt: instant('expires_at').notNull(),
    createdAt: instant('created_at').notNull().defaultNow(),
  },
  (t) => [index('vouchers_user_idx').on(t.userId), check('vouchers_percent', sql`${t.percentBps} between 1 and 10000`)],
);

/** Positions ouvertes et fermées. closed_at vide : position ouverte. */
export const positions = pgTable(
  'positions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    accountId: uuid('account_id').notNull().references(() => simulatedAccounts.id),
    externalId: text('external_id'),
    symbol: text('symbol').notNull(),
    side: text('side').notNull(),
    lots: doublePrecision('lots').notNull(),
    openPrice: doublePrecision('open_price').notNull(),
    openedAt: instant('opened_at').notNull(),
    stopLoss: doublePrecision('stop_loss'),
    takeProfit: doublePrecision('take_profit'),
    closePrice: doublePrecision('close_price'),
    closedAt: instant('closed_at'),
    closeReason: text('close_reason'),
    /** Résultat de la position. Vide si la plateforme ne le donne pas. */
    pnlCents: cents('pnl_cents'),
  },
  (t) => [
    index('positions_open_idx').on(t.accountId).where(sql`${t.closedAt} is null`),
    index('positions_account_idx').on(t.accountId, t.openedAt),
    unique('positions_external_key').on(t.accountId, t.externalId),
    check('positions_side', sql`${t.side} in ('buy', 'sell') and ${t.lots} > 0`),
  ],
);

export const tradingOrders = pgTable(
  'trading_orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    accountId: uuid('account_id').notNull().references(() => simulatedAccounts.id),
    externalId: text('external_id'),
    symbol: text('symbol').notNull(),
    side: text('side').notNull(),
    type: text('type').notNull(),
    lots: doublePrecision('lots').notNull(),
    price: doublePrecision('price'),
    status: text('status').notNull(),
    createdAt: instant('created_at').notNull().defaultNow(),
  },
  (t) => [index('trading_orders_account_idx').on(t.accountId, t.createdAt), unique('trading_orders_external_key').on(t.accountId, t.externalId)],
);

/** Un jour de trading, heure de Paris. */
export const accountDays = pgTable(
  'account_days',
  {
    accountId: uuid('account_id').notNull().references(() => simulatedAccounts.id),
    day: date('day').notNull(),
    startCents: cents('start_cents').notNull(),
    pnlCents: cents('pnl_cents').notNull().default(0),
    /** Nombre de positions ouvertes ce jour-là. */
    opened: integer('opened').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.day] })],
);

/** Histoire d'un compte, en ajout seul : un déclencheur refuse toute modification. */
export const accountEvents = pgTable(
  'account_events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    accountId: uuid('account_id').notNull().references(() => simulatedAccounts.id),
    at: instant('at').notNull().defaultNow(),
    kind: text('kind').notNull(),
    data: jsonb('data').$type<Record<string, string | number | boolean | null>>().notNull().default({}),
  },
  (t) => [index('account_events_idx').on(t.accountId, t.id)],
);

export const payoutRequests = pgTable(
  'payout_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    accountId: uuid('account_id').notNull().references(() => simulatedAccounts.id),
    userId: uuid('user_id').notNull().references(() => users.id),
    gainCents: cents('gain_cents').notNull(),
    amountCents: cents('amount_cents').notNull(),
    status: payoutStatus('status').notNull().default('requested'),
    /** Copie chiffrée du moyen choisi le jour de la demande : un changement ensuite ne détourne pas ce versement. */
    destination: text('destination'),
    note: text('note'),
    reviewedBy: uuid('reviewed_by').references(() => users.id),
    paidReference: text('paid_reference'),
    createdAt: instant('created_at').notNull().defaultNow(),
    updatedAt: instant('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('payouts_user_idx').on(t.userId, t.createdAt),
    index('payouts_status_idx').on(t.status),
    uniqueIndex('payouts_one_open').on(t.accountId).where(sql`${t.status} in ('requested', 'approved')`),
    check('payouts_amount', sql`${t.amountCents} > 0 and ${t.gainCents} >= ${t.amountCents}`),
    check('payouts_paid_proof', sql`${t.status} <> 'paid' or ${t.paidReference} is not null`),
  ],
);

export const contests = pgTable(
  'contests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    startsAt: instant('starts_at').notNull(),
    endsAt: instant('ends_at').notNull(),
    places: integer('places').notNull(),
    status: contestStatus('status').notNull().default('planned'),
    createdAt: instant('created_at').notNull().defaultNow(),
  },
  (t) => [check('contests_dates', sql`${t.endsAt} > ${t.startsAt} and ${t.places} > 0`)],
);

export const contestEntries = pgTable(
  'contest_entries',
  {
    contestId: uuid('contest_id').notNull().references(() => contests.id),
    userId: uuid('user_id').notNull().references(() => users.id),
    accountId: uuid('account_id').notNull().unique().references(() => simulatedAccounts.id),
    /** Nom affiché dans le classement, jamais le nom réel sans accord. */
    alias: text('alias').notNull(),
    finalRank: integer('final_rank'),
    createdAt: instant('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.contestId, t.userId] }), uniqueIndex('contest_alias_key').on(t.contestId, sql`lower(${t.alias})`)],
);

export const tickets = pgTable(
  'support_tickets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull().references(() => users.id),
    subject: text('subject').notNull(),
    status: ticketStatus('status').notNull().default('open'),
    createdAt: instant('created_at').notNull().defaultNow(),
    updatedAt: instant('updated_at').notNull().defaultNow(),
  },
  (t) => [index('tickets_user_idx').on(t.userId, t.updatedAt), index('tickets_status_idx').on(t.status, t.updatedAt)],
);

export const ticketMessages = pgTable(
  'support_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ticketId: uuid('ticket_id').notNull().references(() => tickets.id, { onDelete: 'cascade' }),
    authorId: uuid('author_id').notNull().references(() => users.id),
    fromStaff: boolean('from_staff').notNull(),
    body: text('body').notNull(),
    createdAt: instant('created_at').notNull().defaultNow(),
  },
  (t) => [index('ticket_messages_idx').on(t.ticketId, t.createdAt)],
);

/** Dernier passage de chaque tâche de fond, pour la surveillance. */
export const jobRuns = pgTable('job_runs', {
  job: text('job').primaryKey(),
  lastOkAt: instant('last_ok_at'),
  lastErrorAt: instant('last_error_at'),
  lastError: text('last_error'),
  failures: integer('failures').notNull().default(0),
});

export const alerts = pgTable(
  'alerts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    key: text('key').notNull(),
    message: text('message').notNull(),
    createdAt: instant('created_at').notNull().defaultNow(),
    resolvedAt: instant('resolved_at'),
  },
  (t) => [uniqueIndex('alerts_open_key').on(t.key).where(sql`${t.resolvedAt} is null`)],
);

export const agents = pgTable(
  'agents',
  {
    key: text('key').primaryKey(),
    name: text('name').notNull(),
    enabled: boolean('enabled').notNull().default(false),
    permissions: text('permissions').array().notNull(),
    monthlyBudgetCents: cents('monthly_budget_cents').notNull().default(0),
    updatedAt: instant('updated_at').notNull().defaultNow(),
  },
  (t) => [check('agents_budget', sql`${t.monthlyBudgetCents} >= 0`)],
);

export const agentActions = pgTable(
  'agent_actions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    agent: text('agent').notNull().references(() => agents.key),
    action: text('action').notNull(),
    targetType: text('target_type'),
    targetId: text('target_id'),
    summary: text('summary').notNull(),
    costCents: cents('cost_cents').notNull().default(0),
    status: agentActionStatus('status').notNull(),
    dedupeKey: text('dedupe_key').unique(),
    reviewedBy: uuid('reviewed_by').references(() => users.id),
    createdAt: instant('created_at').notNull().defaultNow(),
  },
  (t) => [index('agent_actions_idx').on(t.agent, t.createdAt), index('agent_actions_status_idx').on(t.status)],
);

/** Interrupteurs généraux, par exemple l'arrêt d'urgence des agents. */
export const settings = pgTable('settings', { key: text('key').primaryKey(), value: boolean('value').notNull(), updatedAt: instant('updated_at').notNull().defaultNow() });

/** Mesure d'audience sans cookie ni donnée personnelle : un compteur par page et par jour. */
export const pageViews = pgTable('page_views', { day: date('day').notNull(), page: text('page').notNull(), views: integer('views').notNull().default(0) }, (t) => [primaryKey({ columns: [t.day, t.page] })]);
