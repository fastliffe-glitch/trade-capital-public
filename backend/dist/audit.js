import { auditLogs } from './db/schema.js';
/** Ne jamais mettre de mot de passe, de jeton ou d'adresse e-mail dans metadata. */
export async function audit(db, req, e) {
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
