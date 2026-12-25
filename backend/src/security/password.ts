import { hash, verify } from '@node-rs/argon2';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';

// Argon2id, réglages minimaux conseillés par l'OWASP : 19 Mio, 2 passages, 1 fil.
const options = { algorithm: 2, memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

export const hashPassword = (password: string) => hash(password, options);

let fake: Promise<string> | undefined;

/** Sans empreinte, vérifie quand même un faux mot de passe : la durée ne révèle pas si le compte existe. */
export async function verifyPassword(stored: string | undefined, password: string): Promise<boolean> {
  const ok = await verify(stored ?? (await (fake ??= hashPassword(randomBytes(24).toString('hex')))), password);
  return stored !== undefined && ok;
}

const tropSimples = ['password', 'motdepasse', 'azerty', 'qwerty', '123456', 'tradecapital'];

export const passwordSchema = z
  .string()
  .min(12, 'Au moins 12 caractères')
  .max(128, '128 caractères au plus')
  .refine((p) => new Set(p).size >= 5 && !tropSimples.some((m) => p.toLowerCase().replaceAll(m, '').length < 6), 'Mot de passe trop simple');
