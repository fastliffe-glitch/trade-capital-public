import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open as openFile } from 'node:fs/promises';
import { Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

// Fichier chiffré AES-256-GCM : marque (4 octets), sel (16), nonce (12), contenu, empreinte (16).
const MARK = Buffer.from('TCS1');
const HEAD = MARK.length + 16 + 12;
const TAG = 16;
const key = (secret: string, salt: Buffer) => scryptSync(secret, salt, 32);

export function seal(secret: string) {
  const [salt, nonce] = [randomBytes(16), randomBytes(12)];
  const cipher = createCipheriv('aes-256-gcm', key(secret, salt), nonce);
  let started = false;
  const head = (t: Transform) => {
    if (!started) t.push(Buffer.concat([MARK, salt, nonce]));
    started = true;
  };
  return new Transform({
    transform(chunk: Buffer, _e, done) {
      head(this);
      done(null, cipher.update(chunk));
    },
    flush(done) {
      head(this);
      this.push(cipher.final());
      done(null, cipher.getAuthTag());
    },
  });
}

/** Rend le contenu déchiffré. L'empreinte n'est vérifiée qu'à la fin : appeler check avant d'utiliser les données. */
export async function* open(file: string, secret: string): AsyncGenerator<Buffer> {
  const handle = await openFile(file, 'r');
  let decipher;
  let end: number;
  try {
    const { size } = await handle.stat();
    if (size < HEAD + TAG) throw new Error('Sauvegarde incomplète');
    const head = Buffer.alloc(HEAD);
    const tag = Buffer.alloc(TAG);
    await handle.read(head, 0, HEAD, 0);
    await handle.read(tag, 0, TAG, size - TAG);
    if (!head.subarray(0, 4).equals(MARK)) throw new Error("Ce fichier n'est pas une sauvegarde chiffrée de Trade Capital");
    decipher = createDecipheriv('aes-256-gcm', key(secret, head.subarray(4, 20)), head.subarray(20));
    decipher.setAuthTag(tag);
    end = size - TAG - 1;
  } finally {
    await handle.close();
  }
  if (end >= HEAD) for await (const chunk of createReadStream(file, { start: HEAD, end })) yield decipher.update(chunk as Buffer);
  try {
    yield decipher.final();
  } catch {
    throw new Error('Sauvegarde abîmée, modifiée, ou mauvais BACKUP_SECRET');
  }
}

export const check = (file: string, secret: string) => pipeline(open(file, secret), new Writable({ write: (_c, _e, done) => done() }));
