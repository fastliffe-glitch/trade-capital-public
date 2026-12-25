import { sql, type SQL } from 'drizzle-orm';
import type { Executor } from '../db/client.js';

// Toutes les listes de l'administration. Chaque vue donne au moins : id, at, email, status.
// Une même requête sert à l'écran et à l'export CSV.

const views = {
  users: sql`select u.id::text, u.created_at as at, u.email, u.status::text, u.display_name as name, u.role, u.country, u.identity_status::text as identity, u.vip_level as vip, u.email_verified_at is not null as verified, u.marketing_consent_at is not null as news from users u`,
  orders: sql`select o.id::text, o.created_at as at, u.email, o.status::text, f.code as offer, o.kind::text, o.amount_cents / 100.0 as amount_eur, o.discount, o.platform, o.payment_provider as provider, o.paid_at from orders o join users u on u.id = o.user_id join offers f on f.id = o.offer_id`,
  accounts: sql`select a.id::text, a.created_at as at, u.email, a.status::text, a.status_reason as reason, a.kind::text, a.phase, r.formula, a.size_cents / 100.0 as size_usd, a.balance_cents / 100.0 as balance_usd, a.equity_cents / 100.0 as equity_usd, a.platform, a.platform_account_id as login, a.sync_failures from simulated_accounts a join users u on u.id = a.user_id join account_rules r on r.id = a.rules_id`,
  trades: sql`select p.id::text, p.opened_at as at, u.email, case when p.closed_at is null then 'open' else 'closed' end as status, p.account_id::text as account, a.kind::text, p.symbol, p.side, p.lots, p.open_price, p.stop_loss, p.take_profit, p.close_price, p.closed_at, p.close_reason, p.pnl_cents / 100.0 as pnl_usd from positions p join simulated_accounts a on a.id = p.account_id join users u on u.id = a.user_id`,
  'trading-orders': sql`select t.id::text, t.created_at as at, u.email, t.status, t.account_id::text as account, t.symbol, t.side, t.type, t.lots, t.price from trading_orders t join simulated_accounts a on a.id = t.account_id join users u on u.id = a.user_id`,
  violations: sql`select e.id::text, e.at, u.email, a.kind::text as status, e.account_id::text as account, e.data->>'regle' as rule, (e.data->>'valeur')::numeric as value_usd, (e.data->>'limite')::numeric as limit_usd from account_events e join simulated_accounts a on a.id = e.account_id join users u on u.id = a.user_id where e.kind = 'violation'`,
  payouts: sql`select p.id::text, p.created_at as at, u.email, p.status::text, p.account_id::text as account, p.gain_cents / 100.0 as gain_usd, p.amount_cents / 100.0 as amount_usd, p.note, p.paid_reference as reference, p.updated_at from payout_requests p join users u on u.id = p.user_id`,
  payments: sql`select p.id::text, p.created_at as at, u.email, p.status::text, p.order_id::text as "order", p.method::text, p.provider, p.amount_cents / 100.0 as amount_eur, p.refunded_cents / 100.0 as refunded_eur, not p.live as test, p.reference from payments p join orders o on o.id = p.order_id join users u on u.id = o.user_id`,
  refunds: sql`select r.id::text, r.created_at as at, u.email, r.status::text, r.order_id::text as "order", r.amount_cents / 100.0 as amount_eur, y.provider, r.reason, r.updated_at from refunds r left join payments y on y.id = r.payment_id join orders o on o.id = r.order_id join users u on u.id = o.user_id`,
  contests: sql`select c.id::text, c.starts_at as at, null::text as email, c.status::text, c.name, c.ends_at, c.places, (select count(*) from contest_entries e where e.contest_id = c.id) as taken from contests c`,
  'contest-entries': sql`select e.account_id::text as id, e.created_at as at, u.email, a.status::text, c.name as contest, e.alias, e.final_rank as rank, (a.balance_cents - a.size_cents) / 100.0 as gain_usd from contest_entries e join contests c on c.id = e.contest_id join simulated_accounts a on a.id = e.account_id join users u on u.id = e.user_id`,
  vip: sql`select u.id::text, u.vip_since as at, u.email, case u.vip_level when 1 then 'vip' else 'elite' end as status, u.display_name as name from users u where u.vip_level > 0`,
  referrals: sql`select o.id::text, o.created_at as at, p.email, o.status::text, u.email as invited, o.amount_cents / 100.0 as amount_eur, v.id is not null as voucher from orders o join users p on p.id = o.referrer_id join users u on u.id = o.user_id left join vouchers v on v.source_key = 'parrainage:' || o.id`,
  vouchers: sql`select v.id::text, v.created_at as at, u.email, case when v.revoked_at is not null then 'revoked' when v.used_order_id is not null then 'used' when v.expires_at < now() then 'expired' else 'usable' end as status, v.reason, v.percent_bps / 100.0 as percent, v.offer_code as offer, v.expires_at from vouchers v join users u on u.id = v.user_id`,
  tickets: sql`select t.id::text, t.updated_at as at, u.email, t.status::text, t.subject, u.vip_level as vip from support_tickets t join users u on u.id = t.user_id`,
  emails: sql`select e.id::text, e.created_at as at, e.recipient as email, e.status::text, e.template, e.attempts, e.last_error as error, e.sent_at from emails e`,
  alerts: sql`select a.id::text, a.created_at as at, null::text as email, case when a.resolved_at is null then 'open' else 'resolved' end as status, a.message from alerts a`,
  'agent-actions': sql`select a.id::text, a.created_at as at, null::text as email, a.status::text, a.agent, a.action, a.summary, a.cost_cents / 100.0 as cost_eur from agent_actions a`,
  audit: sql`select l.id::text, l.at, u.email, case when l.success then 'ok' else 'refus' end as status, l.action, l.actor_role as role, l.target_type, l.target_id, host(l.ip) as ip, l.metadata::text as details from audit_logs l left join users u on u.id = l.actor_id`,
} satisfies Record<string, SQL>;

export type ListName = keyof typeof views;
export const listNames = Object.keys(views) as [ListName, ...ListName[]];
/** Réservées aux administrateurs : le support n'en a pas besoin pour aider un client. */
export const adminOnly: ReadonlySet<ListName> = new Set(['audit', 'agent-actions', 'emails', 'alerts']);

export interface ListFilter {
  limit: number;
  offset: number;
  status?: string | undefined;
  search?: string | undefined;
}
export type Row = Record<string, string | number | boolean | Date | null>;

export async function list(db: Executor, name: ListName, f: ListFilter): Promise<Row[]> {
  const text = f.search?.replace(/[\\%_]/g, '\\$&').toLowerCase();
  const { rows } = await db.execute<Row>(sql`
    select * from (${views[name]}) v
    where ${f.status ? sql`v.status = ${f.status}` : sql`true`}
      and ${text ? sql`(lower(v.email) like ${`%${text}%`} or v.id = ${text})` : sql`true`}
    order by v.at desc nulls last, v.id desc limit ${f.limit} offset ${f.offset}`);
  // PostgreSQL renvoie numeric et bigint en texte.
  return rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'string' && /_(usd|eur)$|^(percent|taken)$/.test(k) ? Number(v) : v])));
}

/** Une cellule de texte qui commence comme une formule est neutralisée : un tableur ne l'exécute pas. */
const cell = (v: Row[string]) => {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString();
  if (typeof v !== 'string') return String(v);
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\n\r;]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};
export const toCsv = (rows: Row[]) => (rows.length ? [Object.keys(rows[0]!), ...rows.map((r) => Object.values(r))] : []).map((r) => r.map(cell).join(',')).join('\r\n');

export async function stats(db: Executor) {
  const { rows } = await db.execute<{ s: Record<string, unknown> }>(sql`select json_build_object(
    'users', (select count(*) from users where role = 'trader'),
    'verified', (select count(*) from users where role = 'trader' and email_verified_at is not null),
    'withTrial', (select count(distinct user_id) from simulated_accounts where kind = 'trial' and user_id in (select id from users where role = 'trader')),
    'buyers', (select count(distinct user_id) from orders where status in ('paid', 'refunded') and user_id in (select id from users where role = 'trader')),
    'orders', (select coalesce(json_object_agg(status, n), '{}') from (select status, count(*) n from orders group by status) x),
    'testRevenueEur', (select coalesce(sum(amount_cents - refunded_cents), 0) / 100.0 from payments where status in ('succeeded', 'refunded')),
    'accounts', (select coalesce(json_agg(json_build_object('kind', kind, 'phase', phase, 'status', status, 'n', n)), '[]') from (select kind, phase, status, count(*) n from simulated_accounts group by kind, phase, status order by kind, phase, status) x),
    'payoutsToReview', (select count(*) from payout_requests where status = 'requested'),
    'payoutsPaidUsd', (select coalesce(sum(amount_cents), 0) / 100.0 from payout_requests where status = 'paid'),
    'maximumOwedUsd', (select coalesce(sum(payout_cap_cents - paid_out_cents), 0) / 100.0 from simulated_accounts where kind = 'rewarded' and status in ('active', 'pending')),
    'gainShareNowUsd', (select coalesce(sum(least(greatest(balance_cents - size_cents, 0) * profit_share_bps / 10000, payout_cap_cents - paid_out_cents)), 0)::bigint / 100.0 from simulated_accounts where kind = 'rewarded' and status = 'active'),
    'openTickets', (select count(*) from support_tickets where status = 'open'),
    'refundsToReview', (select count(*) from refunds where status in ('requested', 'processing')),
    'identitiesToReview', (select count(*) from users where identity_status = 'pending' or (identity_status = 'none' and id in (select user_id from simulated_accounts where status_reason = 'attente_identite'))),
    'accountsToValidate', (select count(*) from simulated_accounts where status = 'pending' and status_reason = 'attente_validation'),
    'accountsToLink', (select count(*) from simulated_accounts where status = 'pending' and status_reason = 'attente_plateforme'),
    'visits', (select coalesce(json_agg(json_build_object('page', page, 'views', n) order by n desc), '[]') from (select page, sum(views)::int n from page_views where day >= current_date - 29 group by page) x),
    'openAlerts', (select count(*) from alerts where resolved_at is null),
    'days', (select json_agg(json_build_object('day', d::date, 'signups', (select count(*) from users where created_at >= d and created_at < d + interval '1 day'), 'orders', (select count(*) from orders where paid_at >= d and paid_at < d + interval '1 day')) order by d) from generate_series(current_date - 29, current_date, interval '1 day') d)
  ) as s`);
  return rows[0]!.s;
}
