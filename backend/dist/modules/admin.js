import { and, desc, eq, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { audit } from '../audit.js';
import { accountRules, auditLogs, simulatedAccounts, users } from '../db/schema.js';
import { AppError, forbidden, notFound, parse } from '../errors.js';
import { me } from '../security/guard.js';
import { revokeAll } from '../security/sessions.js';
import { idParam, publicAccount } from './accounts.js';
const page = { limit: z.coerce.number().int().min(1).max(100).default(50), offset: z.coerce.number().int().min(0).max(100_000).default(0) };
const usersQuery = z.strictObject({ ...page, role: z.enum(['trader', 'support', 'admin']).optional(), search: z.string().trim().min(2).max(100).optional() });
const accountsQuery = z.strictObject({ ...page, userId: z.uuid().optional() });
const auditQuery = z.strictObject({ limit: page.limit, before: z.coerce.number().int().positive().optional(), action: z.string().regex(/^[a-z._]{3,50}$/).optional() });
const roleBody = z.strictObject({ role: z.enum(['trader', 'support', 'admin'], 'Rôle inconnu') });
const statusBody = z.strictObject({ status: z.enum(['active', 'suspended'], 'Statut inconnu') });
const columns = { id: users.id, email: users.email, displayName: users.displayName, role: users.role, status: users.status, createdAt: users.createdAt };
export function adminRoutes(app, db, guard) {
    // Un refus d'accès à l'administration est toujours journalisé.
    const allow = (...roles) => ({
        preHandler: [
            guard.signedIn,
            async (req) => {
                if (roles.includes(me(req).role))
                    return;
                await audit(db, req, { action: 'admin.access_denied', success: false, metadata: { route: `${req.method} ${req.routeOptions.url}` } });
                throw forbidden();
            },
        ],
    });
    app.get('/v1/admin/users', allow('admin', 'support'), async (req) => {
        const q = parse(usersQuery, req.query);
        const text = q.search?.replace(/[\\%_]/g, '\\$&').toLowerCase();
        const rows = await db
            .select(columns)
            .from(users)
            .where(and(q.role && eq(users.role, q.role), text ? sql `(lower(${users.email}) like ${'%' + text + '%'} or lower(${users.displayName}) like ${'%' + text + '%'})` : undefined))
            .orderBy(desc(users.createdAt), desc(users.id))
            .limit(q.limit)
            .offset(q.offset);
        await audit(db, req, { action: 'admin.users_viewed', metadata: { count: rows.length } });
        return { users: rows };
    });
    app.get('/v1/admin/accounts', allow('admin', 'support'), async (req) => {
        const q = parse(accountsQuery, req.query);
        const rows = await db
            .select({ a: simulatedAccounts, r: accountRules })
            .from(simulatedAccounts)
            .innerJoin(accountRules, eq(accountRules.id, simulatedAccounts.rulesId))
            .where(q.userId ? eq(simulatedAccounts.userId, q.userId) : undefined)
            .orderBy(desc(simulatedAccounts.createdAt), desc(simulatedAccounts.id))
            .limit(q.limit)
            .offset(q.offset);
        await audit(db, req, { action: 'admin.accounts_viewed', metadata: { count: rows.length } });
        return { accounts: rows.map((x) => ({ userId: x.a.userId, ...publicAccount(x.a, x.r) })) };
    });
    const change = async (req, set) => {
        const { id } = parse(idParam, req.params);
        if (id === me(req).id)
            throw new AppError(409, 'propre_compte', 'Vous ne pouvez pas modifier votre propre accès.');
        return db.transaction(async (tx) => {
            const [before] = await tx.select(columns).from(users).where(eq(users.id, id)).for('update');
            if (!before)
                throw notFound();
            const [after] = await tx.update(users).set({ ...set, updatedAt: sql `now()` }).where(eq(users.id, id)).returning(columns);
            // Les droits changent : les anciennes sessions s'arrêtent tout de suite.
            await revokeAll(tx, id);
            if ('role' in set)
                await audit(tx, req, { action: 'admin.role_changed', target: ['user', id], metadata: { from: before.role, to: set.role } });
            else
                await audit(tx, req, { action: 'admin.status_changed', target: ['user', id], metadata: { from: before.status, to: set.status } });
            return { user: after };
        });
    };
    app.patch('/v1/admin/users/:id/role', allow('admin'), async (req) => change(req, parse(roleBody, req.body)));
    app.patch('/v1/admin/users/:id/status', allow('admin'), async (req) => change(req, parse(statusBody, req.body)));
    app.get('/v1/admin/audit-logs', allow('admin'), async (req) => {
        const q = parse(auditQuery, req.query);
        const rows = await db.select().from(auditLogs).where(and(q.before ? lt(auditLogs.id, q.before) : undefined, q.action ? eq(auditLogs.action, q.action) : undefined)).orderBy(desc(auditLogs.id)).limit(q.limit);
        await audit(db, req, { action: 'admin.audit_viewed', metadata: { count: rows.length } });
        return { logs: rows, nextBefore: rows.length === q.limit ? rows.at(-1).id : null };
    });
}
