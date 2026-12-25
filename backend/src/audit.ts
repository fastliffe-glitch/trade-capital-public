import type { FastifyRequest } from 'fastify';
import type { Executor } from './db/client.js';
import { auditLogs } from './db/schema.js';

export type AuditAction =
  | 'auth.register'
  | 'auth.login'
  | 'auth.login_failed'
  | 'auth.logout'
  | 'auth.logout_all'
  | 'auth.password_changed'
  | 'auth.password_change_failed'
  | 'account.created'
  | 'account.closed'
  | 'order.drafted'
  | 'order.cancelled'
  | 'admin.access_denied'
  | 'admin.users_viewed'
  | 'admin.accounts_viewed'
  | 'admin.audit_viewed'
  | 'admin.role_changed'
  | 'admin.status_changed'
  | 'cli.role_changed'
  | 'cli.catalog_synced';

interface Entry {
  action: AuditAction;
  success?: boolean;
  actor?: { id: string; role: string } | null;
  target?: [type: string, id: string];
  metadata?: Record<string, string | number | boolean | null>;
}

/** Ne jamais mettre de mot de passe, de jeton ou d'adresse e-mail dans metadata. */
export async function audit(db: Executor, req: FastifyRequest | null, e: Entry) {
  const actor = e.actor === undefined ? req?.user : e.actor;
  await db.insert(auditLogs).values({
    action: e.action,
    success: e.success ?? true,
    actorId: actor?.id,
    actorRole: actor?.role,
    targetType: e.target?.[0],
    targetId: e.target?.[1],
    ip: req?.ip,
    requestId: req?.id,
    metadata: e.metadata ?? {},
  });
}
