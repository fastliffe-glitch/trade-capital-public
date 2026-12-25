import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { audit } from '../audit.js';
import { offers, orders, users } from '../db/schema.js';
import { AppError, notFound, parse, uniqueViolation } from '../errors.js';
import { me } from '../security/guard.js';
import { idParam } from './accounts.js';
const createBody = z.strictObject({ offer: z.string().regex(/^[a-z0-9-]{3,40}$/, 'Offre inconnue') });
const publicOrder = (o, offer) => ({
    id: o.id,
    offer,
    kind: o.kind,
    status: o.status,
    amountCents: o.amountCents,
    currency: o.currency,
    /** Aucun prestataire de paiement n'est relié. */
    paymentAvailable: false,
    createdAt: o.createdAt,
});
export function orderRoutes(app, db, guard) {
    const mine = { preHandler: guard.signedIn };
    app.post('/v1/orders', mine, async (req, reply) => {
        const body = parse(createBody, req.body);
        const userId = me(req).id;
        try {
            const order = await db.transaction(async (tx) => {
                await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
                const [offer] = await tx.select().from(offers).where(and(eq(offers.code, body.offer), eq(offers.active, true)));
                if (!offer)
                    throw new AppError(400, 'offre_inconnue', "Cette offre n'existe pas.");
                if (offer.priceCents === null)
                    throw new AppError(409, 'offre_bientot', "Cette offre n'est pas encore ouverte.");
                if (offer.kind === 'welcome') {
                    const [bought] = await tx.select({ id: orders.id }).from(orders).where(and(eq(orders.userId, userId), sql `${orders.status} in ('paid', 'refunded')`)).limit(1);
                    if (bought)
                        throw new AppError(409, 'bienvenue_indisponible', "L'offre de bienvenue est réservée au premier challenge.");
                }
                // Le prix vient de la base, jamais du navigateur.
                const [created] = await tx.insert(orders).values({ userId, offerId: offer.id, kind: offer.kind, amountCents: offer.priceCents, currency: offer.currency }).returning();
                await audit(tx, req, { action: 'order.drafted', target: ['order', created.id], metadata: { offer: offer.code, amountCents: offer.priceCents } });
                return publicOrder(created, offer.code);
            });
            return await reply.status(201).send({ order });
        }
        catch (e) {
            if (uniqueViolation(e) === 'orders_welcome_once')
                throw new AppError(409, 'bienvenue_deja_prise', "Vous avez déjà une commande avec l'offre de bienvenue.");
            throw e;
        }
    });
    app.get('/v1/orders', mine, async (req) => {
        const rows = await db.select({ o: orders, code: offers.code }).from(orders).innerJoin(offers, eq(offers.id, orders.offerId)).where(eq(orders.userId, me(req).id)).orderBy(desc(orders.createdAt)).limit(100);
        return { orders: rows.map((r) => publicOrder(r.o, r.code)) };
    });
    app.post('/v1/orders/:id/cancel', mine, async (req, reply) => {
        const { id } = parse(idParam, req.params);
        await db.transaction(async (tx) => {
            const done = await tx.update(orders).set({ status: 'cancelled', updatedAt: sql `now()` }).where(and(eq(orders.id, id), eq(orders.userId, me(req).id), eq(orders.status, 'draft'))).returning({ id: orders.id });
            if (!done.length)
                throw notFound();
            await audit(tx, req, { action: 'order.cancelled', target: ['order', id] });
        });
        return reply.status(204).send();
    });
}
