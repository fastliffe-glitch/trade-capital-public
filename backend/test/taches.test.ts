import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, sql } from 'drizzle-orm';
import { SMTPServer } from 'smtp-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runAgents } from '../src/agents/index.js';
import { authorize } from '../src/agents/runtime.js';
import { agentActions, agents, alerts, emails, jobRuns, orders, settings, simulatedAccounts, users, vouchers } from '../src/db/schema.js';
import { jobs, runJob, workerAlive } from '../src/jobs/index.js';
import { createMailer, deliverMails, sendMail } from '../src/mail/outbox.js';
import { buy, call, checkoutBody, close, DAY, db, makeShop, pay, signUp, trade, type Shop } from './helpers.js';

let s: Shop, admin: Awaited<ReturnType<typeof signUp>>;
beforeAll(async () => {
  s = await makeShop({ ADMIN_ALERT_EMAIL: 'equipe@exemple.fr' });
  admin = await signUp(s.app, 'admin');
});
afterAll(async () => (await s.app.close(), await close()));
const run = async (name: string) => {
  const e = await runJob(s.ctx, jobs.find((j) => j.name === name)!);
  if (e) throw e;
};
const get = async (id: string) => (await db.select().from(simulatedAccounts).where(eq(simulatedAccounts.id, id)))[0]!;
const post = (url: string, cookie: string, body?: object) => call(s.app, url, { method: 'POST', cookie, ...(body && { body }) });
const ago = (days: number) => new Date(Date.now() - days * DAY);

describe('e-mails', () => {
  beforeEach(async () => void (await db.delete(emails)));

  it('envoie par SMTP, une seule fois, puis efface le contenu', async () => {
    const seen: string[] = [];
    const server = new SMTPServer({ authOptional: true, disabledCommands: ['STARTTLS'], onData: (stream, _s, done) => { let t = ''; stream.on('data', (d) => (t += d)); stream.on('end', () => (seen.push(t), done())); } });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const mailer = createMailer({ ...s.config, MAIL_PROVIDER: 'smtp', SMTP_URL: `smtp://127.0.0.1:${(server.server.address() as AddressInfo).port}` });
    for (const _ of [1, 2]) await sendMail(db, s.config, { email: 'client@exemple.fr' }, 'verify_email', { token: 'jeton-secret' }, 'meme-cle');
    // Deux workers en même temps : le verrou empêche un double envoi.
    await Promise.all([deliverMails(db, mailer), deliverMails(db, mailer)]);
    server.close();
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatch(/To: client@exemple\.fr/);
    const [m] = await db.select().from(emails);
    expect(m).toMatchObject({ status: 'sent', body: null, attempts: 1 });
  });

  it('réessaie plus tard après une panne, puis abandonne et alerte', async () => {
    await sendMail(db, s.config, { email: 'client@exemple.fr' }, 'password_changed', undefined as never);
    const broken = { send: async () => Promise.reject(new Error('panne SMTP')) };
    expect(await deliverMails(db, broken)).toEqual({ sent: 0, failed: 1 });
    expect(await deliverMails(db, broken)).toEqual({ sent: 0, failed: 0 });
    for (let i = 0; i < 7; i++) {
      await db.update(emails).set({ nextAttemptAt: ago(1) });
      await deliverMails(db, broken);
    }
    expect((await db.select().from(emails).where(eq(emails.recipient, 'client@exemple.fr')))[0]).toMatchObject({ status: 'failed', attempts: 8, body: null, lastError: 'panne SMTP' });
    await run('surveillance');
    const [a] = await db.select().from(alerts).where(eq(alerts.key, 'emails-perdus'));
    expect(a!.resolvedAt).toBeNull();
    expect(await db.select().from(emails).where(eq(emails.recipient, 'equipe@exemple.fr'))).toHaveLength(1);
    await db.delete(emails);
    await run('surveillance');
    expect((await db.select().from(alerts).where(eq(alerts.key, 'emails-perdus')))[0]!.resolvedAt).not.toBeNull();
  });

  it('écrit dans un dossier en développement', async () => {
    const MAIL_DIR = mkdtempSync(join(tmpdir(), 'mails-'));
    await sendMail(db, s.config, { email: 'x@exemple.fr' }, 'welcome', { name: 'Camille' });
    await deliverMails(db, createMailer({ ...s.config, MAIL_PROVIDER: 'file', MAIL_DIR }));
    expect(JSON.parse(readFileSync(join(MAIL_DIR, readdirSync(MAIL_DIR)[0]!), 'utf8'))).toMatchObject({ to: 'x@exemple.fr' });
  });
});

describe('dates et inactivité', () => {
  it('termine un essai après 14 jours, ou après 7 jours sans position', async () => {
    const [a, b, c] = await Promise.all([1, 2, 3].map(() => signUp(s.app)));
    const ids = await Promise.all([a!, b!, c!].map(async (u) => (await post('/v1/accounts', u.cookie, { formula: 'deux', size: 10000 })).json.account.id as string));
    await db.update(simulatedAccounts).set({ expiresAt: ago(0.01) }).where(eq(simulatedAccounts.id, ids[0]!));
    await db.update(simulatedAccounts).set({ startsAt: ago(7.1) }).where(eq(simulatedAccounts.id, ids[1]!));
    await run('comptes');
    expect([(await get(ids[0]!)).statusReason, (await get(ids[1]!)).statusReason, (await get(ids[2]!)).status]).toEqual(['duree_terminee', 'inactivite', 'active']);
  });

  it('prévient 7 jours avant de fermer un compte inactif, et ne ferme jamais sans avoir prévenu', async () => {
    const u = await signUp(s.app);
    const { accountId } = await buy(s, u.cookie);
    await db.update(simulatedAccounts).set({ startsAt: ago(40) }).where(eq(simulatedAccounts.id, accountId!));
    await run('comptes');
    await run('comptes');
    expect((await get(accountId!)).status).toBe('active');
    expect(await db.select().from(emails).where(and(eq(emails.userId, u.id), eq(emails.template, 'inactivity')))).toHaveLength(1);
    // 7 jours après l'avertissement, vus par une horloge avancée dans la base.
    await db.execute(sql`alter table account_events disable trigger account_events_no_change`);
    await db.execute(sql`update account_events set at = at - interval '7 days' where account_id = ${accountId} and kind = 'inactivite_prevenue'`);
    await db.execute(sql`alter table account_events enable trigger account_events_no_change`);
    await run('comptes');
    expect(await get(accountId!)).toMatchObject({ status: 'closed', statusReason: 'inactivite' });
  });

  it('ouvre le compte à la fin des 14 jours de rétractation', async () => {
    const u = await signUp(s.app);
    const { accountId } = await buy(s, u.cookie, 'deux-10000', { earlyStart: false });
    await run('comptes');
    expect((await get(accountId!)).status).toBe('pending');
    await db.update(simulatedAccounts).set({ startsAt: ago(0.01) }).where(eq(simulatedAccounts.id, accountId!));
    await run('comptes');
    expect((await get(accountId!)).status).toBe('active');
  });

  it('arrête un compte en violation même si le client ne revient jamais', async () => {
    const u = await signUp(s.app);
    const { accountId } = await buy(s, u.cookie);
    s.clock.offset += 1000;
    await post(`/v1/accounts/${accountId}/positions`, u.cookie, { symbol: 'EURUSD', side: 'buy', lots: 1 });
    s.market.prices.EURUSD = 1.09;
    s.clock.offset += 5000;
    await run('simulateur');
    s.market.prices.EURUSD = 1.1;
    expect(await get(accountId!)).toMatchObject({ status: 'failed', statusReason: 'perte_jour' });
  });

  it('libère une commande abandonnée et refuse ensuite son paiement', async () => {
    const u = await signUp(s.app);
    const id = (await post('/v1/orders', u.cookie, { offer: 'bienvenue-50000' })).json.order.id;
    const { url } = (await post(`/v1/orders/${id}/checkout`, u.cookie, checkoutBody)).json;
    await db.update(orders).set({ expiresAt: ago(0.1) }).where(eq(orders.id, id));
    await run('commandes');
    expect((await db.select().from(orders).where(eq(orders.id, id)))[0]!.status).toBe('expired');
    expect((await s.app.inject({ url: new URL(url).pathname })).body).toContain('terminée');
    expect((await pay(s, url)).statusCode).toBe(303);
    expect((await db.select().from(orders).where(eq(orders.id, id)))[0]!.status).toBe('expired');
    expect((await post('/v1/orders', u.cookie, { offer: 'bienvenue-50000' })).status).toBe(201);
  });
});

describe('concours', () => {
  it('classe au gain net, exclut les perdants, puis remet les lots aux identités vérifiées', async () => {
    const places = 3;
    const created = await post('/v1/admin/contests', admin.cookie, { name: 'Concours test', startsAt: new Date(Date.now() - 1000).toISOString(), endsAt: new Date(Date.now() + 40 * DAY).toISOString(), places });
    const contestId = created.json.id as string;
    await run('concours');
    const people = await Promise.all([1, 2, 3, 4].map(() => signUp(s.app)));
    const joined = await Promise.all(people.map((u, i) => post(`/v1/contests/${contestId}/join`, u.cookie, { alias: `Pseudo${i}` })));
    expect(joined.map((j) => j.status).sort()).toEqual([201, 201, 201, 409]);
    expect(joined.find((j) => j.status === 409)!.json.error.code).toBe('concours_complet');
    const players = people.map((u, i) => ({ u, id: joined[i]!.json.accountId as string, alias: `Pseudo${i}` })).filter((_, i) => joined[i]!.status === 201);
    const plans = [[100, 100, 100, 100, 100], [150, 150, 150, 150, 150], [900, 10, 10, 10, 10]];
    for (let d = 0; d < 5; d++) {
      for (const [i, p] of players.entries()) await trade(s, p.u.cookie, p.id, plans[i]![d]!);
      s.clock.offset += DAY;
    }
    const board = (await call(s.app, `/v1/contests/${contestId}/ranking`)).json.ranking;
    // Le troisième a le plus gros gain, mais presque tout en un seul jour.
    expect(board.map((r: { alias: string; rank: number | null }) => [r.alias, r.rank])).toEqual([[players[1]!.alias, 1], [players[0]!.alias, 2], [players[2]!.alias, null]]);
    expect(JSON.stringify(board)).not.toContain('@');
    await db.execute(sql`update contests set ends_at = now() where id = ${contestId}`);
    await run('concours');
    expect((await get(players[0]!.id)).status).toBe('closed');
    expect((await post(`/v1/admin/contests/${contestId}/award`, admin.cookie)).json.error.code).toBe('identite_manquante');
    for (const p of players) await post(`/v1/admin/users/${p.u.id}/identity`, admin.cookie, { status: 'verified' });
    expect((await post(`/v1/admin/contests/${contestId}/award`, admin.cookie)).json.winners).toBe(2);
    expect((await post(`/v1/admin/contests/${contestId}/award`, admin.cookie)).status).toBe(409);
    const won = await db.select().from(vouchers).where(eq(vouchers.userId, players[1]!.u.id));
    expect(won.map((v) => [v.percentBps, v.offerCode]).sort()).toEqual([[10_000, 'deux-100000'], [2000, null]]);
    s.clock.offset = 0;
  });
});

describe('VIP', () => {
  it('monte après quatre comptes au plafond et redescend après un compte récompensé perdu', async () => {
    const u = await signUp(s.app);
    const { id: orderId } = await buy(s, u.cookie);
    const [model] = await db.select().from(simulatedAccounts).where(eq(simulatedAccounts.orderId, orderId));
    const { id: _, ...row } = model!;
    for (let phase = 1; phase <= 4; phase++) {
      const o = phase === 1 ? orderId : (await buy(s, u.cookie)).id;
      await db.insert(simulatedAccounts).values({ ...row, orderId: o, kind: 'rewarded', phase: 1, status: 'closed', statusReason: 'plafond_atteint', closedAt: new Date(), platformAccountId: null });
    }
    await run('avantages');
    const level = async () => (await db.select({ v: users.vipLevel }).from(users).where(eq(users.id, u.id)))[0]!.v;
    expect(await level()).toBe(1);
    await run('avantages');
    expect(await db.select().from(vouchers).where(eq(vouchers.sourceKey, `vip:${u.id}`))).toHaveLength(1);
    // Remise VIP de 10 %, 90 % des gains et plafond de 4 %.
    const v = await buy(s, u.cookie);
    expect((await db.select().from(orders).where(eq(orders.id, v.id)))[0]).toMatchObject({ amountCents: 1170, discount: 'vip' });
    expect(await get(v.accountId!)).toMatchObject({ profitShareBps: 9000, payoutCapCents: 40_000 });
    await db.insert(simulatedAccounts).values({ ...row, orderId: v.id, kind: 'rewarded', phase: 1, status: 'failed', statusReason: 'perte_totale', closedAt: new Date(), platformAccountId: null });
    await run('avantages');
    expect(await level()).toBe(0);
  });
});

describe('tâches de fond', () => {
  it('signale une tâche après trois échecs de suite, puis ferme l’alerte quand elle repart', async () => {
    let ok = false;
    const job = { name: 'essai', everySeconds: 1, run: async () => (ok ? undefined : Promise.reject(new Error('panne'))) };
    for (let i = 0; i < 3; i++) expect((await runJob(s.ctx, job))!.message).toBe('panne');
    const open = async () => (await db.select().from(alerts).where(and(eq(alerts.key, 'tache:essai'), sql`resolved_at is null`))).length;
    expect(await open()).toBe(1);
    ok = true;
    expect(await runJob(s.ctx, job)).toBeNull();
    expect(await open()).toBe(0);
  });

  it('passe toutes les tâches et signale un worker arrêté', async () => {
    for (const j of jobs) await run(j.name);
    expect(await workerAlive(s.ctx)).toBe(true);
    expect((await call(s.app, '/health/worker')).status).toBe(200);
    await db.update(jobRuns).set({ lastOkAt: ago(1) }).where(eq(jobRuns.job, 'surveillance'));
    expect((await call(s.app, '/health/worker')).status).toBe(503);
  });
});

describe('agents', () => {
  const stop = (stopped: boolean) => post('/v1/admin/agents/stop', admin.cookie, { stopped });
  const enable = (key: string, body: object) => call(s.app, `/v1/admin/agents/${key}`, { method: 'PATCH', cookie: admin.cookie, body });

  it('ne font rien tant qu’une personne ne les active pas', async () => {
    expect(await runAgents(s.ctx)).toBe(0);
    expect(await authorize(db, 'fraude', { permission: 'signaler', summary: 'x' })).toBe('refused');
    await stop(false);
    expect(await authorize(db, 'fraude', { permission: 'signaler', summary: 'x' })).toBe('refused');
    expect((await enable('fraude', { enabled: true })).status).toBe(200);
    expect(await authorize(db, 'fraude', { permission: 'signaler', summary: 'x' })).toBe('done');
    await stop(true);
    expect(await authorize(db, 'fraude', { permission: 'signaler', summary: 'x' })).toBe('refused');
  });

  it('ne peuvent jamais toucher aux paiements, versements ou comptes, même si la base est modifiée', async () => {
    await stop(false);
    await db.update(agents).set({ enabled: true, permissions: ['signaler', 'modifier_paiement', 'modifier_versement', 'modifier_compte'] }).where(eq(agents.key, 'risques'));
    for (const permission of ['modifier_paiement', 'modifier_versement', 'modifier_compte'] as const) expect(await authorize(db, 'risques', { permission, summary: 'x' }), permission).toBe('refused');
    expect(await authorize(db, 'risques', { permission: 'supprimer' as never, summary: 'x' })).toBe('refused');
  });

  it('respectent le budget du mois, même avec des demandes en parallèle', async () => {
    await enable('analyse', { enabled: true, monthlyBudgetCents: 100 });
    const r = await Promise.all(Array.from({ length: 5 }, () => authorize(db, 'analyse', { permission: 'signaler', summary: 'appel', costCents: 40 })));
    expect(r.filter((x) => x === 'done')).toHaveLength(2);
    expect(await authorize(db, 'analyse', { permission: 'signaler', summary: 'négatif', costCents: -500 })).toBe('refused');
  });

  it('demandent l’accord d’une personne pour une réponse au client', async () => {
    expect((await enable('support', { enabled: true })).json.error.code).toBe('agent_non_relie');
    await db.update(agents).set({ enabled: true }).where(eq(agents.key, 'support'));
    expect(await authorize(db, 'support', { permission: 'proposer_reponse', summary: 'Bonjour' })).toBe('awaiting_approval');
    const [a] = await db.select().from(agentActions).where(eq(agentActions.status, 'awaiting_approval'));
    expect((await post(`/v1/admin/agent-actions/${a!.id}/review`, admin.cookie, { approve: true })).json.status).toBe('approved');
    expect((await post(`/v1/admin/agent-actions/${a!.id}/review`, admin.cookie, { approve: false })).status).toBe(404);
  });

  it('signalent une seule fois plusieurs clients sur la même adresse IP', async () => {
    const ip = '203.0.113.7';
    for (let i = 0; i < 3; i++) await call(s.app, '/v1/auth/register', { ip, body: { email: `meme-ip-${i}@exemple.fr`, password: 'phrase-de-test-9f2k', displayName: 'Test', ageConfirmed: true } });
    await runAgents(s.ctx);
    await runAgents(s.ctx);
    const found = await db.select().from(agentActions).where(and(eq(agentActions.agent, 'fraude'), sql`summary like '3 comptes%'`));
    expect(found).toHaveLength(1);
    await db.update(settings).set({ value: true });
  });
});
