import { eq, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit } from '../audit.js';
import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import { users } from '../db/schema.js';
import { AppError, parse, tooMany, uniqueViolation } from '../errors.js';
import { me, type Guard } from '../security/guard.js';
import { hashPassword, passwordSchema, verifyPassword } from '../security/password.js';
import { cookieName, cookieOptions, createSession, revokeAll, revokeSession } from '../security/sessions.js';

const email = z.string().trim().toLowerCase().max(254).pipe(z.email('Adresse e-mail invalide'));
const registerBody = z.strictObject({
  email,
  password: passwordSchema,
  // Lettres, espaces, tirets et apostrophes : ni balise ni caractère de contrôle.
  displayName: z.string().trim().min(2, 'Au moins 2 caractères').max(60).regex(/^[\p{L}\p{M}\p{N} .'’_-]+$/u, 'Caractère non accepté'),
  ageConfirmed: z.literal(true, 'Le service est réservé aux personnes de 18 ans et plus'),
});
const loginBody = z.strictObject({ email, password: z.string().min(1).max(128) });
const passwordBody = z.strictObject({ currentPassword: z.string().min(1).max(128), newPassword: passwordSchema });

const publicUser = (u: { id: string; email: string; displayName: string; role: string }) => ({ id: u.id, email: u.email, displayName: u.displayName, role: u.role });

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

  app.post('/v1/auth/register', { preHandler: limiter(10, '1 hour', (r) => `register:${r.ip}`) }, async (req, reply) => {
    const body = parse(registerBody, req.body);
    const passwordHash = await hashPassword(body.password);
    let user;
    try {
      [user] = await db.insert(users).values({ email: body.email, displayName: body.displayName, passwordHash, ageConfirmedAt: new Date() }).returning();
    } catch (e) {
      if (uniqueViolation(e) === undefined) throw e;
      throw new AppError(409, 'inscription_impossible', 'Impossible de créer un compte avec cette adresse. Si vous en avez déjà un, connectez-vous.');
    }
    const expiresAt = await open(req, reply, user!, 'auth.register');
    return reply.status(201).send({ user: publicUser(user!), sessionExpiresAt: expiresAt });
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
    const expiresAt = await open(req, reply, user, 'auth.login');
    return { user: publicUser(user), sessionExpiresAt: expiresAt };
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
      await revokeAll(tx, id, sessionId);
      await audit(tx, req, { action: 'auth.password_changed' });
    });
    return reply.status(204).send();
  });
}
