import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import type { Config } from '../config.js';

export const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
export const randomToken = () => randomBytes(32).toString('base64url');

/** Clé séparée par usage : une clé qui fuit n'ouvre pas le reste. */
export const deriveKey = (secret: string, usage: string) => Buffer.from(hkdfSync('sha256', secret, '', usage, 32));

export function encrypt(c: Config, usage: string, text: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', deriveKey(c.APP_SECRETS[0]!, usage), iv);
  const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
}

/** Essaie chaque clé connue : une ancienne clé reste lisible pendant la rotation. */
export function decrypt(c: Config, usage: string, value: string): string {
  const raw = Buffer.from(value, 'base64');
  for (const secret of c.APP_SECRETS)
    try {
      const d = createDecipheriv('aes-256-gcm', deriveKey(secret, usage), raw.subarray(0, 12), { authTagLength: 16 });
      d.setAuthTag(raw.subarray(12, 28));
      return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
    } catch {
      continue;
    }
  throw new Error('Donnée chiffrée illisible : clé absente de APP_SECRETS');
}
