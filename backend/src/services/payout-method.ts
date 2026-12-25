import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Config } from '../config.js';
import { decrypt, encrypt } from '../security/crypto.js';

const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const sha = (b: Buffer) => createHash('sha256').update(b).digest();

/** Adresse Tron : 25 octets en base 58, dont 4 de contrôle. Une faute de frappe est refusée. */
function tron(v: string) {
  if (!/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(v)) return false;
  let n = 0n;
  for (const c of v) n = n * 58n + BigInt(alphabet.indexOf(c));
  const raw = Buffer.from(n.toString(16).padStart(50, '0'), 'hex');
  return raw.length === 25 && raw[0] === 0x41 && sha(sha(raw.subarray(0, 21))).subarray(0, 4).equals(raw.subarray(21));
}
/** IBAN : le reste de la division par 97 doit être 1. */
function iban(v: string) {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(v)) return false;
  const digits = (v.slice(4) + v.slice(0, 4)).replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  return BigInt(digits) % 97n === 1n;
}

const evm = (v: string) => /^0x[0-9a-fA-F]{40}$/.test(v);
const checks = { 'usdt-tron': tron, 'usdc-polygon': evm, 'usdc-ethereum': evm, virement: iban } as const;
export type PayoutKind = keyof typeof checks;
export const payoutKinds = Object.keys(checks) as [PayoutKind, ...PayoutKind[]];

export const payoutMethodSchema = z
  .strictObject({ kind: z.enum(payoutKinds, 'Moyen de versement inconnu'), address: z.string().trim().max(120), holder: z.string().trim().min(2, 'Nom du titulaire obligatoire').max(120).regex(/^[^<>\p{Cc}]+$/u, 'Caractère non accepté') })
  .transform((m) => ({ ...m, address: m.kind === 'virement' ? m.address.replace(/\s/g, '').toUpperCase() : m.address }))
  .refine((m) => checks[m.kind](m.address), { path: ['address'], message: 'Cette adresse ne correspond pas au moyen choisi. Copiez-la de nouveau.' });
export type PayoutMethod = z.output<typeof payoutMethodSchema>;

const USAGE = 'versement';
export const sealMethod = (c: Config, m: PayoutMethod) => encrypt(c, USAGE, JSON.stringify(m));
export const readMethod = (c: Config, v: string) => JSON.parse(decrypt(c, USAGE, v)) as PayoutMethod;
/** Pour le client : assez pour reconnaître son adresse, jamais l'adresse entière. */
export const maskMethod = (m: PayoutMethod) => ({ kind: m.kind, address: `${m.address.slice(0, 4)}…${m.address.slice(-4)}`, holder: m.holder });
