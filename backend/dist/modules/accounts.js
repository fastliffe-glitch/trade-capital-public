import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { audit } from '../audit.js';
import { accountRules, offers, simulatedAccounts as accounts, users } from '../db/schema.js';
import { AppError, notFound, parse } from '../errors.js';
import { me } from '../security/guard.js';
import { dollars, publicRules } from './catalog.js';
const createBody = z.strictObject({
    formula: z.enum(['deux', 'une', 'direct'], 'Formule inconnue'),
    size: z.int('Taille invalide').positive().max(1_000_000),
});
export const idParam = z.strictObject({ id: z.uuid('Identifiant invalide') });
export const publicAccount = (a, r) => ({
    id: a.id,
    kind: a.kind,
    status: a.status,
    statusReason: a.statusReason,
    phase: a.phase,
    simulated: true,
    simulatedSize: dollars(a.sizeCents),
    simulatedBalance: dollars(a.balanceCents),
    /** Faux tant qu'aucune plateforme de trading n'est reliée. */
    tradingConnected: a.platformAccountId !== null,
    rules: publicRules(r),
    createdAt: a.createdAt,
    closedAt: a.closedAt,
});
export function accountRoutes(app, db, guard) {
    const mine = { preHandler: guard.signedIn };
    // Seuls les essais gratuits se créent ici. Un compte de challenge viendra d'une commande payée, dans une phase suivante.
    app.post('/v1/accounts', mine, async (req, reply) => {
        const body = parse(createBody, req.body);
        const userId = me(req).id;
        const result = await db.transaction(async (tx) => {
            // Verrou : deux demandes en même temps ne créent pas deux essais actifs.
            await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
            const [found] = await tx
                .select({ rules: accountRules, offer: offers })
                .from(offers)
                .innerJoin(accountRules, eq(accountRules.id, offers.rulesId))
                .where(and(eq(accountRules.formula, body.formula), eq(accountRules.active, true), eq(offers.active, true), eq(offers.kind, 'standard'), eq(offers.sizeCents, body.size * 100)));
            if (!found)
                throw new AppError(400, 'taille_indisponible', "Cette taille n'existe pas pour cette formule.");
            const old = await tx
                .update(accounts)
                .set({ status: 'closed', statusReason: 'remplace', closedAt: sql `now()`, updatedAt: sql `now()` })
                .where(and(eq(accounts.userId, userId), eq(accounts.kind, 'trial'), eq(accounts.status, 'active')))
                .returning({ id: accounts.id });
            for (const o of old)
                await audit(tx, req, { action: 'account.closed', target: ['simulated_account', o.id], metadata: { reason: 'remplace' } });
            const cents = found.offer.sizeCents;
            const [created] = await tx
                .insert(accounts)
                .values({ userId, rulesId: found.rules.id, kind: 'trial', sizeCents: cents, balanceCents: cents, dayStartCents: cents, peakCents: cents })
                .returning();
            await audit(tx, req, { action: 'account.created', target: ['simulated_account', created.id], metadata: { kind: 'trial', formula: body.formula, size: body.size } });
            return publicAccount(created, found.rules);
        });
        return reply.status(201).send({ account: result });
    });
    app.get('/v1/accounts', mine, async (req) => {
        const rows = await db
            .select({ a: accounts, r: accountRules })
            .from(accounts)
            .innerJoin(accountRules, eq(accountRules.id, accounts.rulesId))
            .where(eq(accounts.userId, me(req).id))
            .orderBy(desc(accounts.createdAt))
            .limit(100);
        return { accounts: rows.map((x) => publicAccount(x.a, x.r)) };
    });
    app.get('/v1/accounts/:id', mine, async (req) => {
        const { id } = parse(idParam, req.params);
        const [row] = await db
            .select({ a: accounts, r: accountRules })
            .from(accounts)
            .innerJoin(accountRules, eq(accountRules.id, accounts.rulesId))
            .where(and(eq(accounts.id, id), eq(accounts.userId, me(req).id)));
        if (!row)
            throw notFound();
        return { account: publicAccount(row.a, row.r) };
    });
}
