import { and, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit } from '../audit.js';
import type { Context } from '../context.js';
import { emailTokens, users } from '../db/schema.js';
import { AppError, parse, tooMany, uniqueViolation } from '../errors.js';
import { notify, sendMail } from '../mail/outbox.js';
import { providerNamed } from '../payments/provider.js';
import { confirmation, confirmIdentity, newBackupCodes } from '../security/confirm.js';
import { me, type Guard } from '../security/guard.js';
import { cookieName, cookieOptions, revokeAll } from '../security/sessions.js';
import { maskMethod, payoutMethodSchema, readMethod, sealMethod } from '../services/payout-method.js';
import { deleteUser, exportData } from '../services/privacy.js';
import { createToken, emailSchema, tokenBody, useToken } from './auth.js';

const emailBody = z.strictObject({ ...confirmation, newEmail: emailSchema });
const confirmBody = z.strictObject(confirmation);
const deleteBody = z.strictObject({ ...confirmation, sure: z.literal(true, 'Confirmez la suppression') });
const methodBody = z.strictObject({ ...confirmation, method: payoutMethodSchema });
export const privacyBodies = { emailBody, confirmBody, deleteBody, methodBody, tokenBody };

/** Adresse e-mail, codes de secours, moyen de versement, copie et suppression de ses données. */
export function privacyRoutes(app: FastifyInstance, ctx: Context, guard: Guard) {
  const { db, config } = ctx;
  const check = app.createRateLimit({ max: 10, timeWindow: '15 minutes', keyGenerator: (req: FastifyRequest) => `confirm:${me(req).id}` });
  const sensitive = {
    preHandler: [
      guard.signedIn,
      async (req: FastifyRequest) => {
        const r = await check(req);
        if (!r.isAllowed && r.isExceeded) throw tooMany();
      },
    ],
  };

  // La nouvelle adresse ne remplace l'ancienne qu'après l'ouverture du lien. La réponse ne dit pas si elle est déjà prise.
  app.post('/v1/profile/email', sensitive, async (req, reply) => {
    const body = parse(emailBody, req.body);
    const u = await confirmIdentity(db, config, req, body);
    if (body.newEmail === u.email.toLowerCase()) throw new AppError(400, 'meme_adresse', 'C’est déjà votre adresse.');
    await db.transaction(async (tx) => {
      const [taken] = await tx.select({ id: users.id }).from(users).where(eq(sql`lower(${users.email})`, body.newEmail));
      if (!taken) await sendMail(tx, config, { userId: u.id, email: body.newEmail }, 'change_email', { token: await createToken(tx, u.id, 'change_email', 60, body.newEmail) });
      await sendMail(tx, config, { userId: u.id, email: u.email }, 'email_change_asked', undefined);
      await audit(tx, req, { action: 'auth.email_change_requested' });
    });
    return reply.status(202).send({ message: 'Ouvrez le lien envoyé à la nouvelle adresse pour terminer.' });
  });
  app.post('/v1/auth/change-email', { config: { rateLimit: { max: 20, timeWindow: '15 minutes' } } }, async (req, reply) => {
    const body = parse(tokenBody, req.body);
    try {
      await db.transaction(async (tx) => {
        const t = await useToken(tx, 'change_email', body.token);
        const [old] = await tx.select({ email: users.email }).from(users).where(eq(users.id, t.userId)).for('update');
        await tx.update(users).set({ email: t.newEmail!, emailVerifiedAt: sql`now()`, updatedAt: sql`now()` }).where(eq(users.id, t.userId));
        await tx.update(emailTokens).set({ usedAt: sql`now()` }).where(and(eq(emailTokens.userId, t.userId), isNull(emailTokens.usedAt)));
        await revokeAll(tx, t.userId);
        await sendMail(tx, config, { userId: t.userId, email: old!.email }, 'email_changed', undefined);
        await audit(tx, req, { action: 'auth.email_changed', actor: null, target: ['user', t.userId] });
      });
    } catch (e) {
      if (uniqueViolation(e) !== undefined) throw new AppError(409, 'adresse_indisponible', 'Cette adresse ne peut pas être utilisée.');
      throw e;
    }
    return reply.status(204).send();
  });

  app.post('/v1/auth/2fa/backup-codes', sensitive, async (req) => {
    const u = await confirmIdentity(db, config, req, parse(confirmBody, req.body));
    if (!u.totpEnabledAt) throw new AppError(409, 'etape_manquante', 'Activez d’abord la double authentification.');
    const backup = await db.transaction((tx) => newBackupCodes(tx, u.id));
    await audit(db, req, { action: 'auth.backup_codes_renewed' });
    return { backupCodes: backup };
  });

  app.get('/v1/profile/payout-method', { preHandler: guard.signedIn }, async (req) => {
    const [u] = await db.select({ m: users.payoutMethod }).from(users).where(eq(users.id, me(req).id));
    return { method: u!.m && maskMethod(readMethod(config, u!.m)) };
  });
  app.post('/v1/profile/payout-method', sensitive, async (req) => {
    const body = parse(methodBody, req.body);
    const u = await confirmIdentity(db, config, req, body);
    await db.transaction(async (tx) => {
      await tx.update(users).set({ payoutMethod: sealMethod(config, body.method), updatedAt: sql`now()` }).where(eq(users.id, u.id));
      await notify(tx, u.id, 'Moyen de versement changé', 'Si ce n’est pas vous, changez votre mot de passe et écrivez au support.', '#/versements');
      await sendMail(tx, config, { userId: u.id, email: u.email }, 'payout_method_changed', undefined);
      await audit(tx, req, { action: 'profile.payout_method_changed', metadata: { kind: body.method.kind } });
    });
    return { method: maskMethod(body.method) };
  });

  app.post('/v1/profile/export', sensitive, async (req, reply) => {
    const u = await confirmIdentity(db, config, req, parse(confirmBody, req.body));
    const data = await exportData(db, u.id);
    await audit(db, req, { action: 'profile.exported' });
    return reply.header('content-disposition', 'attachment; filename="mes-donnees-trade-capital.json"').send({ ...data, moyenDeVersement: u.payoutMethod && readMethod(config, u.payoutMethod) });
  });

  app.post('/v1/profile/delete', sensitive, async (req, reply) => {
    const u = await confirmIdentity(db, config, req, parse(deleteBody, req.body));
    const open = await db.transaction((tx) => deleteUser(tx, ctx, req, u.id));
    for (const p of open) if (p.checkoutId) await providerNamed(ctx.payments, p.provider)?.expireCheckout(p.checkoutId).catch((err: unknown) => req.log.warn({ err }, 'Page de paiement non fermée'));
    return reply.clearCookie(cookieName(config), cookieOptions(config)).status(204).send();
  });
}
