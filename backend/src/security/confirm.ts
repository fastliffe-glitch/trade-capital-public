import { and, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { audit } from '../audit.js';
import type { Config } from '../config.js';
import type { Db, Executor } from '../db/client.js';
import { backupCodes, users } from '../db/schema.js';
import { AppError } from '../errors.js';
import { decrypt, sha256 } from './crypto.js';
import { me } from './guard.js';
import { verifyPassword } from './password.js';
import { checkTotp } from './totp.js';

type UserRow = typeof users.$inferSelect;
const letters = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** Code de l'application, ou code de secours écrit avec ou sans tirets. */
export const secondFactor = z.string().trim().toUpperCase().regex(/^(\d{6}|[A-Z2-9]{4}(-?[A-Z2-9]{4}){3})$/, 'Un code à 6 chiffres, ou un code de secours');

/** Vérifie un code et le marque utilisé. La condition sur l'ancienne étape empêche deux connexions avec le même code. */
export async function useCode(db: Executor, config: Config, user: UserRow, value: string, enable = false) {
  const step = checkTotp(decrypt(config, 'totp', user.totpSecret!), value, user.totpLastStep);
  if (step === null) return false;
  const done = await db.update(users).set({ totpLastStep: step, ...(enable && { totpEnabledAt: new Date() }) }).where(and(eq(users.id, user.id), sql`coalesce(${users.totpLastStep}, -1) < ${step}`)).returning({ id: users.id });
  return done.length === 1;
}

/** Dix codes neufs. Les anciens ne marchent plus. Seule leur empreinte est gardée. */
export async function newBackupCodes(tx: Executor, userId: string) {
  await tx.delete(backupCodes).where(eq(backupCodes.userId, userId));
  // 16 caractères parmi 31 : environ 79 bits, impossible à deviner. Les octets trop grands sont jetés pour rester équitable.
  const pick = (): string => {
    let s = '';
    while (s.length < 16) for (const b of randomBytes(24)) if (b < 248 && s.length < 16) s += letters[b % 31];
    return s;
  };
  const codes = Array.from({ length: 10 }, pick);
  await tx.insert(backupCodes).values(codes.map((c) => ({ userId, codeHash: sha256(c) })));
  return codes.map((c) => c.match(/.{4}/g)!.join('-'));
}

/** Accepte le code du téléphone ou un code de secours, une seule fois chacun. */
export async function useSecondFactor(db: Executor, config: Config, req: FastifyRequest, user: UserRow, value: string) {
  if (/^\d{6}$/.test(value)) return useCode(db, config, user, value);
  const done = await db.update(backupCodes).set({ usedAt: sql`now()` }).where(and(eq(backupCodes.userId, user.id), eq(backupCodes.codeHash, sha256(value.replaceAll('-', ''))), isNull(backupCodes.usedAt))).returning({ id: backupCodes.id });
  if (done.length) await audit(db, req, { action: 'auth.backup_code_used', actor: null, target: ['user', user.id] });
  return done.length === 1;
}

export const confirmation = { currentPassword: z.string().min(1).max(128), code: secondFactor.optional() };

/** Redemande le mot de passe, et le code si la double authentification est active, avant une action sensible. */
export async function confirmIdentity(db: Db, config: Config, req: FastifyRequest, body: { currentPassword: string; code?: string | undefined }) {
  const [user] = await db.select().from(users).where(eq(users.id, me(req).id));
  if (!(await verifyPassword(user?.passwordHash, body.currentPassword))) {
    await audit(db, req, { action: 'auth.password_change_failed', success: false });
    throw new AppError(400, 'mot_de_passe_incorrect', 'Le mot de passe actuel est incorrect.');
  }
  if (user!.totpEnabledAt) {
    if (!body.code) throw new AppError(400, 'code_requis', 'Entrez aussi le code de votre application, ou un code de secours.');
    if (!(await useSecondFactor(db, config, req, user!, body.code))) {
      await audit(db, req, { action: 'auth.2fa_failed', success: false });
      throw new AppError(400, 'code_incorrect', 'Code incorrect ou déjà utilisé.');
    }
  }
  return user!;
}
