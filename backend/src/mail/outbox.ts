import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { and, asc, eq, lte, sql } from 'drizzle-orm';
import nodemailer from 'nodemailer';
import type { Config } from '../config.js';
import type { Db, Executor } from '../db/client.js';
import { emails, notifications } from '../db/schema.js';
import { render, type Template, type templates } from './templates.js';

/** Écrit l'e-mail dans la même transaction que l'action : si elle échoue, rien ne part. */
export async function sendMail<T extends Template>(db: Executor, c: Config, to: { userId?: string; email: string }, template: T, data: Parameters<(typeof templates)[T]>[0], dedupeKey?: string) {
  const m = render(template, data, c.PUBLIC_URL);
  await db.insert(emails).values({ userId: to.userId, recipient: to.email, template, subject: m.subject, body: { text: m.text, html: m.html }, dedupeKey }).onConflictDoNothing({ target: emails.dedupeKey });
}

export const notify = (db: Executor, userId: string, title: string, body: string, link?: string) => db.insert(notifications).values({ userId, title, body, link });

export interface Mailer {
  send(m: { id: string; to: string; subject: string; text: string; html: string }): Promise<void>;
}

export function createMailer(c: Config): Mailer | null {
  if (c.MAIL_PROVIDER === 'none') return null;
  if (c.MAIL_PROVIDER === 'file')
    return {
      async send(m) {
        await mkdir(c.MAIL_DIR, { recursive: true });
        await writeFile(join(c.MAIL_DIR, `${Date.now()}-${m.id}.json`), JSON.stringify(m, null, 2));
      },
    };
  const transport = nodemailer.createTransport(c.SMTP_URL!, { from: c.MAIL_FROM });
  return {
    // Le même Message-ID à chaque essai aide les messageries à écarter un doublon.
    send: async (m) => void (await transport.sendMail({ to: m.to, subject: m.subject, text: m.text, html: m.html, messageId: `<${m.id}@${new URL(c.PUBLIC_URL).hostname}>` })),
  };
}

const MAX_ATTEMPTS = 8;

/** Envoie les e-mails en attente. Un échec est réessayé de plus en plus tard, puis abandonné. */
export async function deliverMails(db: Db, mailer: Mailer | null, limit = 20) {
  if (!mailer) return { sent: 0, failed: 0 };
  let sent = 0;
  let failed = 0;
  for (let i = 0; i < limit; i++) {
    const more = await db.transaction(async (tx) => {
      const [m] = await tx.select().from(emails).where(and(eq(emails.status, 'pending'), lte(emails.nextAttemptAt, sql`now()`))).orderBy(asc(emails.nextAttemptAt)).limit(1).for('update', { skipLocked: true });
      if (!m) return false;
      try {
        await mailer.send({ id: m.id, to: m.recipient, subject: m.subject, ...m.body! });
        await tx.update(emails).set({ status: 'sent', sentAt: sql`now()`, body: null, attempts: m.attempts + 1, lastError: null }).where(eq(emails.id, m.id));
        sent++;
      } catch (e) {
        const attempts = m.attempts + 1;
        const lost = attempts >= MAX_ATTEMPTS;
        await tx.update(emails).set({ status: lost ? 'failed' : 'pending', ...(lost && { body: null }), attempts, lastError: String(e instanceof Error ? e.message : e).slice(0, 300), nextAttemptAt: sql`now() + make_interval(secs => ${30 * 2 ** attempts})` }).where(eq(emails.id, m.id));
        failed++;
      }
      return true;
    });
    if (!more) break;
  }
  return { sent, failed };
}
