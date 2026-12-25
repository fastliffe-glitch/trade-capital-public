import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

// Codes à 6 chiffres des applications d'authentification : RFC 6238, SHA-1, 30 secondes.
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function newTotpSecret(): string {
  return Array.from(randomBytes(32), (b) => ALPHABET[b & 31]).join('');
}

function decode(secret: string): Buffer {
  let bits = '';
  for (const c of secret) bits += ALPHABET.indexOf(c).toString(2).padStart(5, '0');
  return Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
}

export function totpCode(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', decode(secret)).update(counter).digest();
  const offset = h[h.length - 1]! & 15;
  return String((h.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

export const totpStep = (now = Date.now()) => Math.floor(now / 30_000);

/** Renvoie l'étape du code accepté, ou null. Une étape déjà utilisée est refusée : un code vu ne sert pas deux fois. */
export function checkTotp(secret: string, code: string, lastStep: number | null, now = Date.now()): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const current = totpStep(now);
  for (const step of [current, current - 1, current + 1])
    if (step > (lastStep ?? -1) && timingSafeEqual(Buffer.from(totpCode(secret, step)), Buffer.from(code))) return step;
  return null;
}

export const totpUri = (secret: string, email: string) => `otpauth://totp/${encodeURIComponent(`Trade Capital:${email}`)}?secret=${secret}&issuer=${encodeURIComponent('Trade Capital')}`;
