import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, isNull, ne, sql } from 'drizzle-orm';
import type { Config } from '../config.js';
import type { Executor } from '../db/client.js';
import { sessions, users } from '../db/schema.js';

export type Role = 'trader' | 'support' | 'admin';
export interface CurrentUser {
  id: string;
  email: string;
  displayName: string;
  role: Role;
  sessionId: string;
  emailVerified: boolean;
  twoFactor: boolean;
}

const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const shape = /^[A-Za-z0-9_-]{43}$/;

/** __Host- impose HTTPS, le chemin / et aucun sous-domaine. Impossible en développement sans HTTPS. */
export const cookieName = (c: Config) => (c.NODE_ENV === 'production' ? '__Host-tc_session' : 'tc_session');
export const cookieOptions = (c: Config) => ({ httpOnly: true, secure: c.NODE_ENV === 'production', sameSite: 'lax' as const, path: '/' });

export async function createSession(db: Executor, c: Config, user: { id: string; role: string }, meta: { ip: string; userAgent: string | undefined }) {
  const token = randomBytes(32).toString('base64url');
  const hours = user.role === 'trader' ? c.SESSION_TTL_HOURS : c.STAFF_SESSION_TTL_HOURS;
  const expiresAt = new Date(Date.now() + hours * 3600_000);
  await db.insert(sessions).values({ userId: user.id, tokenHash: digest(token), expiresAt, ip: meta.ip, userAgent: meta.userAgent?.slice(0, 300) });
  return { token, expiresAt };
}

/** Retrouve l'utilisateur d'un jeton. Session expirée, inactive, révoquée ou compte suspendu : null. */
export async function readSession(db: Executor, c: Config, token: string | undefined): Promise<CurrentUser | null> {
  if (!token || !shape.test(token)) return null;
  const idle = sql`now() - make_interval(mins => ${c.SESSION_IDLE_MINUTES})`;
  const [row] = await db
    .select({ id: users.id, email: users.email, displayName: users.displayName, role: users.role, verifiedAt: users.emailVerifiedAt, totpAt: users.totpEnabledAt, sessionId: sessions.id, lastSeenAt: sessions.lastSeenAt })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.tokenHash, digest(token)), isNull(sessions.revokedAt), gt(sessions.expiresAt, sql`now()`), gt(sessions.lastSeenAt, idle), eq(users.status, 'active')));
  if (!row) return null;
  const { lastSeenAt, role, verifiedAt, totpAt, ...user } = row;
  // Une écriture par minute au plus.
  if (Date.now() - lastSeenAt.getTime() > 60_000) await db.update(sessions).set({ lastSeenAt: sql`now()` }).where(eq(sessions.id, row.sessionId));
  return { ...user, role: role as Role, emailVerified: verifiedAt !== null, twoFactor: totpAt !== null };
}

export const revokeSession = (db: Executor, id: string) => db.update(sessions).set({ revokedAt: sql`now()` }).where(and(eq(sessions.id, id), isNull(sessions.revokedAt)));

export const revokeAll = (db: Executor, userId: string, except?: string) =>
  db.update(sessions).set({ revokedAt: sql`now()` }).where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt), except ? ne(sessions.id, except) : undefined));
