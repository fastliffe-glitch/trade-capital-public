import { eq, isNotNull } from 'drizzle-orm';
import { loadConfig } from '../config.js';
import { payoutRequests, users } from '../db/schema.js';
import { decrypt, encrypt } from '../security/crypto.js';
import { run } from './run.js';

// Chiffre de nouveau avec la première clé de APP_SECRETS les secrets de double authentification et les moyens de versement.
// À lancer après avoir mis la nouvelle clé en tête. Ensuite, l'ancienne clé peut être retirée.
await run(async (db) => {
  const config = loadConfig();
  const again = (usage: string, v: string) => encrypt(config, usage, decrypt(config, usage, v));
  let done = 0;
  for (const { id } of await db.select({ id: users.id }).from(users))
    await db.transaction(async (tx) => {
      const [u] = await tx.select({ s: users.totpSecret, m: users.payoutMethod }).from(users).where(eq(users.id, id)).for('update');
      if (!u?.s && !u?.m) return;
      await tx.update(users).set({ ...(u.s && { totpSecret: again('totp', u.s) }), ...(u.m && { payoutMethod: again('versement', u.m) }) }).where(eq(users.id, id));
      done += Number(!!u.s) + Number(!!u.m);
    });
  for (const { id } of await db.select({ id: payoutRequests.id }).from(payoutRequests).where(isNotNull(payoutRequests.destination)))
    await db.transaction(async (tx) => {
      const [p] = await tx.select({ d: payoutRequests.destination }).from(payoutRequests).where(eq(payoutRequests.id, id)).for('update');
      if (!p?.d) return;
      await tx.update(payoutRequests).set({ destination: again('versement', p.d) }).where(eq(payoutRequests.id, id));
      done++;
    });
  return `${done} donnée(s) chiffrée(s) avec la nouvelle clé. L'ancienne clé peut être retirée de APP_SECRETS.`;
});
