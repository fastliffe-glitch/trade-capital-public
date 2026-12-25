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
  | 'auth.email_verified'
  | 'auth.reset_requested'
  | 'auth.password_reset'
  | 'auth.2fa_enabled'
  | 'auth.2fa_failed'
  | 'auth.backup_code_used'
  | 'auth.backup_codes_renewed'
  | 'auth.email_change_requested'
  | 'auth.email_changed'
  | 'profile.updated'
  | 'profile.purchases_blocked'
  | 'profile.exported'
  | 'profile.payout_method_changed'
  | 'profile.deleted'
  | 'account.created'
  | 'account.ended'
  | 'account.closed'
  | 'order.drafted'
  | 'order.cancelled'
  | 'order.checkout'
  | 'order.paid'
  | 'order.expired'
  | 'payment.failed'
  | 'payment.rejected'
  | 'refund.requested'
  | 'refund.approved'
  | 'refund.rejected'
  | 'refund.confirmed'
  | 'refund.succeeded'
  | 'refund.failed'
  | 'payout.requested'
  | 'payout.approved'
  | 'payout.rejected'
  | 'payout.paid'
  | 'contest.joined'
  | 'ticket.opened'
  | 'vip.changed'
  | 'admin.access_denied'
  | 'admin.users_viewed'
  | 'admin.accounts_viewed'
  | 'admin.audit_viewed'
  | 'admin.data_viewed'
  | 'admin.exported'
  | 'admin.payout_viewed'
  | 'admin.identity_reviewed'
  | 'admin.account_validated'
  | 'admin.account_linked'
  | 'admin.account_closed'
  | 'admin.contest_created'
  | 'admin.contest_awarded'
  | 'admin.voucher_granted'
  | 'admin.ticket_answered'
  | 'admin.agent_changed'
  | 'admin.agents_stopped'
  | 'admin.agent_action_reviewed'
  | 'admin.alert_resolved'
  | 'admin.role_changed'
  | 'admin.status_changed'
  | 'cli.role_changed'
  | 'cli.2fa_reset'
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
