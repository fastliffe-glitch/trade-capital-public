import { sql } from 'drizzle-orm';
import type { Context } from '../context.js';
import { alert } from '../services/alerts.js';
import { authorize, runnable } from './runtime.js';

// Trois agents à règles fixes, sans modèle d'IA et sans coût. Ils lisent et signalent, rien d'autre.
// L'agent support n'a pas de code : il demande un modèle d'IA, qui n'est pas relié.

interface Finding { key: string; summary: string; target: [string, string] }
const find = async (ctx: Context, query: ReturnType<typeof sql>) =>
  (await ctx.db.execute<{ key: string; summary: string; type: string; id: string }>(query)).rows.map((r): Finding => ({ key: r.key, summary: r.summary, target: [r.type, r.id] }));

const detectors: Record<string, (ctx: Context) => Promise<Finding[]>> = {
  risques: (ctx) =>
    find(ctx, sql`
      select 'proche:' || a.id || ':' || a.day as key, 'user' as type, a.user_id::text as id,
        'Compte à plus de 80 % de sa perte du jour' as summary
      from simulated_accounts a join account_rules r on r.id = a.rules_id
      where a.status = 'active' and a.kind <> 'trial' and (a.day_start_cents - a.equity_cents) * 10000.0 > 0.8 * r.daily_loss_bps * a.size_cents
      union all
      select 'opposees:' || min(p.id::text), 'user', a.user_id::text, 'Positions opposées sur plusieurs comptes de la même personne : ' || p.symbol
      from positions p join simulated_accounts a on a.id = p.account_id
      where p.closed_at is null and a.kind <> 'trial'
      group by a.user_id, p.symbol having count(distinct p.side) = 2 and count(distinct a.id) > 1`),
  fraude: (ctx) =>
    find(ctx, sql`
      select 'ip:' || host(s.ip) || ':' || count(distinct s.user_id) as key, 'user' as type, min(s.user_id::text) as id,
        count(distinct s.user_id) || ' comptes clients se connectent depuis la même adresse IP' as summary
      from sessions s where s.created_at > now() - interval '30 days' and s.ip is not null
      group by s.ip having count(distinct s.user_id) >= 3
      union all
      select 'facturation:' || md5(lower(o.billing->>'lastName') || lower(o.billing->>'address')) || ':' || count(distinct o.user_id), 'user', min(o.user_id::text),
        count(distinct o.user_id) || ' comptes clients ont pris l''offre de bienvenue avec le même nom et la même adresse'
      from orders o where o.kind = 'welcome' and o.status = 'paid'
      group by lower(o.billing->>'lastName'), lower(o.billing->>'address') having count(distinct o.user_id) >= 2`),
  analyse: (ctx) =>
    find(ctx, sql`
      select 'jour:' || current_date as key, 'rapport' as type, current_date::text as id,
        'Hier : ' || (select count(*) from users where created_at >= current_date - 1 and created_at < current_date) || ' inscriptions, '
        || (select count(*) from orders where paid_at >= current_date - 1 and paid_at < current_date) || ' commandes payées, '
        || (select count(*) from payout_requests where status = 'requested') || ' versements à contrôler, '
        || (select count(*) from support_tickets where status = 'open') || ' messages sans réponse' as summary`),
};

export async function runAgents(ctx: Context) {
  let reported = 0;
  for (const [key, detect] of Object.entries(detectors)) {
    if (!(await runnable(ctx.db, key))) continue;
    for (const f of await detect(ctx)) {
      if ((await authorize(ctx.db, key, { permission: 'signaler', summary: f.summary, dedupeKey: `${key}:${f.key}`, target: f.target })) !== 'done') continue;
      reported++;
      if (key !== 'analyse') await alert(ctx.db, ctx.config, `agent:${key}:${f.key}`, f.summary);
    }
  }
  return reported;
}
