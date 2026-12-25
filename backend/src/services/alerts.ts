import type { Config } from '../config.js';
import type { Executor } from '../db/client.js';
import { alerts } from '../db/schema.js';
import { sendMail } from '../mail/outbox.js';

/** Ouvre une alerte, une seule fois tant qu'elle n'est pas réglée, et prévient l'équipe par e-mail. */
export async function alert(db: Executor, c: Config, key: string, message: string) {
  const [created] = await db.insert(alerts).values({ key, message }).onConflictDoNothing().returning({ id: alerts.id });
  if (created && c.ADMIN_ALERT_EMAIL) await sendMail(db, c, { email: c.ADMIN_ALERT_EMAIL }, 'admin_alert', { message }, `alerte:${created.id}`);
}
