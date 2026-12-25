import { eq, isNotNull } from 'drizzle-orm';
import { loadConfig } from '../config.js';
import { users } from '../db/schema.js';
import { decrypt, encrypt } from '../security/crypto.js';
import { run } from './run.js';

// Chiffre de nouveau les secrets de double authentification avec la première clé de APP_SECRETS.
// À lancer après avoir mis la nouvelle clé en tête. Ensuite, l'ancienne clé peut être retirée.
await run(async (db) => {
  const config = loadConfig();
  const rows = await db.select({ id: users.id }).from(users).where(isNotNull(users.totpSecret));
  for (const { id } of rows)
    await db.transaction(async (tx) => {
      const [u] = await tx.select({ s: users.totpSecret }).from(users).where(eq(users.id, id)).for('update');
      if (u?.s) await tx.update(users).set({ totpSecret: encrypt(config, 'totp', decrypt(config, 'totp', u.s)) }).where(eq(users.id, id));
    });
  return `${rows.length} secret(s) chiffré(s) avec la nouvelle clé. L'ancienne clé peut être retirée de APP_SECRETS.`;
});
