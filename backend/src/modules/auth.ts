import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit } from '../audit.js';
import type { Config } from '../config.js';
import type { Db, Executor } from '../db/client.js';
import { emailTokens, users } from '../db/schema.js';
import { AppError, parse, tooMany, uniqueViolation } from '../errors.js';
import { sendMail } from '../mail/outbox.js';
import { newBackupCodes, secondFactor, useCode, useSecondFactor } from '../security/confirm.js';
import { encrypt, randomToken, sha256 } from '../security/crypto.js';
import { me, type Guard } from '../security/guard.js';
import { hashPassword, passwordSchema, verifyPassword } from '../security/password.js';
import { cookieName, cookieOptions, createSession, revokeAll, revokeSession } from '../security/sessions.js';
import { newTotpSecret, totpUri } from '../security/totp.js';

export const emailSchema = z.string().trim().toLowerCase().max(254).pipe(z.email('Adresse e-mail invalide'));
const registerBody = z.strictObject({
  email: emailSchema,
  password: passwordSchema,
  // Lettres, espaces, tirets et apostrophes : ni balise ni caractère de contrôle.
  displayName: z.string().trim().min(2, 'Au moins 2 caractères').max(60).regex(/^[\p{L}\p{M}\p{N} .'’_-]+$/u, 'Caractère non accepté'),
  ageConfirmed: z.literal(true, 'Le service est réservé aux personnes de 18 ans et plus'),
  country: z.string().regex(/^[A-Z]{2}$/, 'Code pays à 2 lettres attendu').optional(),
  marketing: z.boolean().default(false),
});
const code = z.string().regex(/^\d{6}$/, '6 chiffres attendus');
const loginBody = z.strictObject({ email: emailSchema, password: z.string().min(1).max(128), code: secondFactor.optional() });
const passwordBody = z.strictObject({ currentPassword: z.string().min(1).max(128), newPassword: passwordSchema });
const token = z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'Lien invalide');
export const tokenBody = z.strictObject({ token });
const forgotBody = z.strictObject({ email: emailSchema });
const resetBody = z.strictObject({ token, password: passwordSchema });
const codeBody = z.strictObject({ code });
export const authBodies = { registerBody, loginBody, passwordBody, tokenBody, forgotBody, resetBody, codeBody };

const publicUser = (u: { id: string; email: string; displayName: string; role: string; emailVerified: boolean; twoFactor: boolean }) => ({ id: u.id, email: u.email, displayName: u.displayName, role: u.role, emailVerified: u.emailVerified, twoFactor: u.twoFactor });
const fromRow = (u: typeof users.$inferSelect) => publicUser({ ...u, emailVerified: u.emailVerifiedAt !== null, twoFactor: u.totpEnabledAt !== null });

/** Crée un lien à usage unique. Les liens précédents du même type ne marchent plus. */
export async function createToken(tx: Executor, userId: string, kind: 'verify_email' | 'reset_password' | 'change_email', minutes: number, newEmail?: string) {
  const value = randomToken();
  await tx.update(emailTokens).set({ usedAt: sql`now()` }).where(and(eq(emailTokens.userId, userId), eq(emailTokens.kind, kind), isNull(emailTokens.usedAt)));
  await tx.insert(emailTokens).values({ userId, kind, tokenHash: sha256(value), newEmail, expiresAt: new Date(Date.now() + minutes * 60_000) });
  return value;
}
export async function useToken(tx: Executor, kind: string, value: string) {
  const [t] = await tx.update(emailTokens).set({ usedAt: sql`now()` }).where(and(eq(emailTokens.tokenHash, sha256(value)), eq(emailTokens.kind, kind), isNull(emailTokens.usedAt), gt(emailTokens.expiresAt, sql`now()`))).returning({ userId: emailTokens.userId, newEmail: emailTokens.newEmail });
  if (!t) throw new AppError(400, 'lien_invalide', 'Ce lien n’est plus valable. Demandez-en un nouveau.');
  return t;
}

/** Un nouveau mot de passe annule un changement d'adresse demandé par quelqu'un d'autre. */
const cancelEmailChange = (tx: Executor, userId: string) => tx.update(emailTokens).set({ usedAt: sql`now()` }).where(and(eq(emailTokens.userId, userId), eq(emailTokens.kind, 'change_email'), isNull(emailTokens.usedAt)));

export function authRoutes(app: FastifyInstance, db: Db, config: Config, guard: Guard) {
  const limiter = (max: number, timeWindow: string, key: (req: FastifyRequest) => string) => {
    const check = app.createRateLimit({ max, timeWindow, keyGenerator: key });
    return async (req: FastifyRequest) => {
      const r = await check(req);
      if (!r.isAllowed && r.isExceeded) throw tooMany();
    };
  };
  const bodyEmail = (req: FastifyRequest) => String((req.body as { email?: unknown } | null)?.email ?? '').trim().toLowerCase().slice(0, 254);

  const open = async (req: FastifyRequest, reply: FastifyReply, user: { id: string; role: string }, action: 'auth.register' | 'auth.login') => {
    const s = await createSession(db, config, user, { ip: req.ip, userAgent: req.headers['user-agent'] });
    await audit(db, req, { action, actor: user, target: ['user', user.id] });
    reply.setCookie(cookieName(config), s.token, { ...cookieOptions(config), expires: s.expiresAt });
    return s.expiresAt;
  };

  const row = async (id: string) => (await db.select().from(users).where(eq(users.id, id)))[0]!;

  app.post('/v1/auth/register', { preHandler: limiter(10, '1 hour', (r) => `register:${r.ip}`) }, async (req, reply) => {
    const body = parse(registerBody, req.body);
    const passwordHash = await hashPassword(body.password);
    let user;
    try {
      user = await db.transaction(async (tx) => {
        const now = new Date();
        const [u] = await tx.insert(users).values({ email: body.email, displayName: body.displayName, country: body.country, passwordHash, ageConfirmedAt: now, marketingConsentAt: body.marketing ? now : null }).returning();
        await sendMail(tx, config, { userId: u!.id, email: u!.email }, 'welcome', { name: u!.displayName });
        await sendMail(tx, config, { userId: u!.id, email: u!.email }, 'verify_email', { token: await createToken(tx, u!.id, 'verify_email', 24 * 60) });
        return u!;
      });
    } catch (e) {
      if (uniqueViolation(e) === undefined) throw e;
      throw new AppError(409, 'inscription_impossible', 'Impossible de créer un compte avec cette adresse. Si vous en avez déjà un, connectez-vous.');
    }
    const expiresAt = await open(req, reply, user, 'auth.register');
    return reply.status(201).send({ user: fromRow(user), sessionExpiresAt: expiresAt });
  });

  const loginLimits = [limiter(30, '15 minutes', (r) => `login-ip:${r.ip}`), limiter(5, '15 minutes', (r) => `login:${r.ip}:${bodyEmail(r)}`)];
  app.post('/v1/auth/login', { preHandler: loginLimits }, async (req, reply) => {
    const body = parse(loginBody, req.body);
    const [user] = await db.select().from(users).where(eq(sql`lower(${users.email})`, body.email));
    const ok = (await verifyPassword(user?.passwordHash, body.password)) && user?.status === 'active';
    if (!ok || !user) {
      await audit(db, req, { action: 'auth.login_failed', success: false, actor: null, ...(user && { target: ['user', user.id] as [string, string] }) });
      throw new AppError(401, 'identifiants_incorrects', 'E-mail ou mot de passe incorrect.');
    }
    if (user.totpEnabledAt) {
      // Réponse donnée seulement après le bon mot de passe.
      if (!body.code) throw new AppError(401, 'code_requis', 'Entrez le code à 6 chiffres de votre application, ou un code de secours.');
      if (!(await useSecondFactor(db, config, req, user, body.code))) {
        await audit(db, req, { action: 'auth.2fa_failed', success: false, actor: null, target: ['user', user.id] });
        throw new AppError(401, 'code_incorrect', 'Code incorrect ou déjà utilisé.');
      }
    }
    const expiresAt = await open(req, reply, user, 'auth.login');
    return { user: fromRow(user), sessionExpiresAt: expiresAt };
  });

  app.get('/v1/auth/me', { preHandler: guard.signedIn }, async (req) => ({ user: publicUser(me(req)) }));

  app.post('/v1/auth/logout', { preHandler: guard.signedIn }, async (req, reply) => {
    await revokeSession(db, me(req).sessionId);
    await audit(db, req, { action: 'auth.logout' });
    return reply.clearCookie(cookieName(config), cookieOptions(config)).status(204).send();
  });

  app.post('/v1/auth/logout-all', { preHandler: guard.signedIn }, async (req, reply) => {
    await revokeAll(db, me(req).id);
    await audit(db, req, { action: 'auth.logout_all' });
    return reply.clearCookie(cookieName(config), cookieOptions(config)).status(204).send();
  });

  app.post('/v1/auth/password', { preHandler: [guard.signedIn, limiter(5, '15 minutes', (r) => `password:${me(r).id}`)] }, async (req, reply) => {
    const body = parse(passwordBody, req.body);
    const { id, sessionId } = me(req);
    const [user] = await db.select({ passwordHash: users.passwordHash }).from(users).where(eq(users.id, id));
    if (!(await verifyPassword(user?.passwordHash, body.currentPassword))) {
      await audit(db, req, { action: 'auth.password_change_failed', success: false });
      throw new AppError(400, 'mot_de_passe_incorrect', 'Le mot de passe actuel est incorrect.');
    }
    const passwordHash = await hashPassword(body.newPassword);
    await db.transaction(async (tx) => {
      await tx.update(users).set({ passwordHash, updatedAt: sql`now()` }).where(eq(users.id, id));
      await cancelEmailChange(tx, id);
      await revokeAll(tx, id, sessionId);
      await audit(tx, req, { action: 'auth.password_changed' });
      await sendMail(tx, config, { userId: id, email: me(req).email }, 'password_changed', undefined);
    });
    return reply.status(204).send();
  });

  app.post('/v1/auth/verify-email', { preHandler: limiter(20, '15 minutes', (r) => `verify:${r.ip}`) }, async (req, reply) => {
    const body = parse(tokenBody, req.body);
    await db.transaction(async (tx) => {
      const { userId: id } = await useToken(tx, 'verify_email', body.token);
      await tx.update(users).set({ emailVerifiedAt: sql`coalesce(${users.emailVerifiedAt}, now())`, updatedAt: sql`now()` }).where(eq(users.id, id));
      await audit(tx, req, { action: 'auth.email_verified', actor: null, target: ['user', id] });
    });
    return reply.status(204).send();
  });

  app.post('/v1/auth/verify-email/resend', { preHandler: [guard.signedIn, limiter(3, '15 minutes', (r) => `resend:${me(r).id}`)] }, async (req, reply) => {
    const u = me(req);
    if (!u.emailVerified) await db.transaction(async (tx) => sendMail(tx, config, { userId: u.id, email: u.email }, 'verify_email', { token: await createToken(tx, u.id, 'verify_email', 24 * 60) }));
    return reply.status(204).send();
  });

  // Même réponse que l'adresse existe ou non.
  app.post('/v1/auth/password/forgot', { preHandler: [limiter(10, '1 hour', (r) => `forgot-ip:${r.ip}`), limiter(3, '1 hour', (r) => `forgot:${bodyEmail(r)}`)] }, async (req, reply) => {
    const body = parse(forgotBody, req.body);
    const [u] = await db.select({ id: users.id, email: users.email }).from(users).where(and(eq(sql`lower(${users.email})`, body.email), eq(users.status, 'active')));
    if (u)
      await db.transaction(async (tx) => {
        await sendMail(tx, config, { userId: u.id, email: u.email }, 'reset_password', { token: await createToken(tx, u.id, 'reset_password', 60) });
        await audit(tx, req, { action: 'auth.reset_requested', actor: null, target: ['user', u.id] });
      });
    return reply.status(202).send({ message: 'Si cette adresse a un compte, un e-mail vient de partir.' });
  });

  app.post('/v1/auth/password/reset', { preHandler: limiter(20, '15 minutes', (r) => `reset:${r.ip}`) }, async (req, reply) => {
    const body = parse(resetBody, req.body);
    const passwordHash = await hashPassword(body.password);
    await db.transaction(async (tx) => {
      const { userId: id } = await useToken(tx, 'reset_password', body.token);
      // Avoir reçu ce lien prouve aussi que l'adresse est la bonne.
      const [u] = await tx.update(users).set({ passwordHash, emailVerifiedAt: sql`coalesce(${users.emailVerifiedAt}, now())`, updatedAt: sql`now()` }).where(eq(users.id, id)).returning({ email: users.email });
      await cancelEmailChange(tx, id);
      await revokeAll(tx, id);
      await sendMail(tx, config, { userId: id, email: u!.email }, 'password_changed', undefined);
      await audit(tx, req, { action: 'auth.password_reset', actor: null, target: ['user', id] });
    });
    return reply.status(204).send();
  });

  const codeLimit = limiter(10, '15 minutes', (r) => `2fa:${me(r).id}`);
  app.post('/v1/auth/2fa/setup', { preHandler: [guard.signedIn, codeLimit] }, async (req) => {
    const u = me(req);
    if (u.twoFactor) throw new AppError(409, 'deja_active', 'La double authentification est déjà active.');
    const secret = newTotpSecret();
    await db.update(users).set({ totpSecret: encrypt(config, 'totp', secret), totpLastStep: null }).where(eq(users.id, u.id));
    return { secret, uri: totpUri(secret, u.email) };
  });
  app.post('/v1/auth/2fa/enable', { preHandler: [guard.signedIn, codeLimit] }, async (req) => {
    const body = parse(codeBody, req.body);
    const u = await row(me(req).id);
    if (!u.totpSecret || u.totpEnabledAt) throw new AppError(409, 'etape_manquante', 'Recommencez l’activation.');
    if (!(await useCode(db, config, u, body.code, true))) throw new AppError(400, 'code_incorrect', 'Code incorrect. Vérifiez l’heure de votre téléphone.');
    const codes = await db.transaction((tx) => newBackupCodes(tx, u.id));
    await revokeAll(db, u.id, me(req).sessionId);
    await audit(db, req, { action: 'auth.2fa_enabled' });
    return { backupCodes: codes };
  });
}
