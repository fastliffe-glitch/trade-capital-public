import { eq, sql } from 'drizzle-orm';
import { audit } from '../audit.js';
import { users } from '../db/schema.js';
import { revokeAll } from '../security/sessions.js';
import { run } from './run.js';
// Sert surtout à nommer le premier administrateur : npm run user:role -- adresse@exemple.fr admin
const [email, role] = process.argv.slice(2);
await run(async (db) => {
    if (!email || !role || !['trader', 'support', 'admin'].includes(role))
        throw new Error('Usage : npm run user:role -- adresse@exemple.fr trader|support|admin');
    return db.transaction(async (tx) => {
        const [u] = await tx.select({ id: users.id, role: users.role }).from(users).where(eq(sql `lower(${users.email})`, email.toLowerCase())).for('update');
        if (!u)
            throw new Error("Aucun utilisateur avec cette adresse. Il doit d'abord s'inscrire.");
        await tx.update(users).set({ role, updatedAt: sql `now()` }).where(eq(users.id, u.id));
        await revokeAll(tx, u.id);
        await audit(tx, null, { action: 'cli.role_changed', target: ['user', u.id], metadata: { from: u.role, to: role } });
        return `Rôle changé : ${u.role} vers ${role}. Ses sessions ont été fermées.`;
    });
});
