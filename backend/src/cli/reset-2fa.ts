import { eq, sql } from 'drizzle-orm';
import { audit } from '../audit.js';
import { backupCodes, users } from '../db/schema.js';
import { revokeAll } from '../security/sessions.js';
import { run } from './run.js';

// Téléphone perdu : npm run user:reset-2fa -- adresse@exemple.fr. Vérifiez d'abord l'identité de la personne.
const [email] = process.argv.slice(2);
await run((db) =>
  db.transaction(async (tx) => {
    if (!email) throw new Error('Usage : npm run user:reset-2fa -- adresse@exemple.fr');
    const [u] = await tx.update(users).set({ totpSecret: null, totpEnabledAt: null, totpLastStep: null }).where(eq(sql`lower(${users.email})`, email.toLowerCase())).returning({ id: users.id });
    if (!u) throw new Error('Aucun utilisateur avec cette adresse.');
    await tx.delete(backupCodes).where(eq(backupCodes.userId, u.id));
    await revokeAll(tx, u.id);
    await audit(tx, null, { action: 'cli.2fa_reset', target: ['user', u.id] });
    return 'Double authentification retirée. Ses sessions ont été fermées.';
  }),
);
