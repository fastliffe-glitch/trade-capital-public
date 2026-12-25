import { and, eq, gte, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { agentActions, agents, settings } from '../db/schema.js';

// Cadre commun à tous les agents. Aucune action sans passer par authorize().
// Ajouter un agent = une ligne dans la table agents, et une fonction dans index.ts.

/**
 * Ce que chaque permission autorise. Une permission inconnue est refusée.
 * « approval » : l'agent propose, une personne décide. « never » : interdit à tout agent, même si la base dit le contraire.
 */
export const PERMISSIONS = {
  lire_comptes: 'direct',
  lire_commandes: 'direct',
  lire_tickets: 'direct',
  lire_statistiques: 'direct',
  signaler: 'direct',
  proposer_reponse: 'approval',
  modifier_paiement: 'never',
  modifier_versement: 'never',
  modifier_compte: 'never',
} as const;
export type Permission = keyof typeof PERMISSIONS;

export interface AgentAction {
  permission: Permission;
  summary: string;
  target?: [type: string, id: string];
  /** Coût estimé en centimes d'euro, par exemple l'appel à un modèle. */
  costCents?: number;
  dedupeKey?: string;
}
export type Verdict = 'done' | 'awaiting_approval' | 'refused' | 'duplicate';

/** Contrôle puis journalise une action. À appeler avant de lire, d'écrire ou de payer un modèle. */
export async function authorize(db: Db, key: string, a: AgentAction): Promise<Verdict> {
  return db.transaction(async (tx) => {
    const [stop] = await tx.select().from(settings).where(eq(settings.key, 'agents_stopped'));
    // Verrou sur l'agent : deux actions en même temps ne peuvent pas dépasser ensemble le budget.
    const [agent] = await tx.select().from(agents).where(eq(agents.key, key)).for('update');
    if (!agent) return 'refused';
    const cost = a.costCents ?? 0;
    const [spent] = await tx.select({ cents: sql<number>`coalesce(sum(${agentActions.costCents}), 0)::float` }).from(agentActions).where(and(eq(agentActions.agent, key), gte(agentActions.createdAt, sql`date_trunc('month', now())`), sql`${agentActions.status} <> 'refused'`));
    const mode = PERMISSIONS[a.permission] as string | undefined;
    let refusal: string | null = null;
    if (!stop || stop.value) refusal = 'arrêt général';
    else if (!agent.enabled) refusal = 'agent désactivé';
    else if (mode === undefined || mode === 'never' || !agent.permissions.includes(a.permission)) refusal = 'permission absente';
    else if (cost < 0 || spent!.cents + cost > agent.monthlyBudgetCents) refusal = 'budget dépassé';
    const status = refusal ? 'refused' : mode === 'approval' ? 'awaiting_approval' : 'done';
    const [saved] = await tx
      .insert(agentActions)
      .values({ agent: key, action: a.permission, targetType: a.target?.[0], targetId: a.target?.[1], summary: (refusal ? `Refusé, ${refusal} : ` : '') + a.summary.slice(0, 1000), costCents: refusal ? 0 : cost, status, dedupeKey: refusal ? null : a.dedupeKey })
      .onConflictDoNothing({ target: agentActions.dedupeKey })
      .returning({ id: agentActions.id });
    return saved ? status : 'duplicate';
  });
}

/** Évite de remplir le journal de refus quand tout est arrêté. */
export async function runnable(db: Db, key: string) {
  const [r] = await db.select({ on: sql<boolean>`${agents.enabled} and not coalesce((select s.value::boolean from settings s where s.key = 'agents_stopped'), true)` }).from(agents).where(eq(agents.key, key));
  return r?.on ?? false;
}
