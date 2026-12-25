import pg from 'pg';
import pino from 'pino';
import { loadConfig } from './config.js';
import { createContext } from './context.js';
import { connect } from './db/client.js';
import { jobs, runJob } from './jobs/index.js';

// Tâches de fond, dans un processus séparé de l'API. Un verrou PostgreSQL garantit qu'un seul worker travaille.

const LOCK = 7_410_223;
const config = loadConfig();
const log = pino({ level: config.LOG_LEVEL, base: { service: 'worker' } });
const { db, close } = connect(config.DATABASE_URL, config.DATABASE_POOL_MAX);
const ctx = createContext(config, db);

let stopping = false;
const timers = new Set<NodeJS.Timeout>();
const running = new Set<Promise<void>>();
const holder = new pg.Client({ connectionString: config.DATABASE_URL, keepAlive: true });

async function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const t of timers) clearTimeout(t);
  await Promise.allSettled(running);
  await holder.end().catch(() => undefined);
  await close();
  process.exitCode = code;
}
process.on('SIGTERM', () => void stop());
process.on('SIGINT', () => void stop());
// Sans cette connexion, le verrou est perdu : on s'arrête et l'hébergeur relance le worker.
holder.on('error', (err) => (log.error({ err: err.message }, 'Verrou perdu'), void stop(1)));

const wait = (ms: number, then: () => void) => {
  const t = setTimeout(() => (timers.delete(t), then()), ms);
  timers.add(t);
};
function loop(job: (typeof jobs)[number]) {
  if (stopping) return;
  const p = (async () => {
    const start = Date.now();
    const error = await runJob(ctx, job).catch((e: unknown) => (e instanceof Error ? e : new Error(String(e))));
    if (error) log.error({ job: job.name, err: error }, 'Tâche en échec');
    else log.debug({ job: job.name, ms: Date.now() - start }, 'Tâche faite');
  })();
  running.add(p);
  void p.finally(() => {
    running.delete(p);
    if (!stopping) wait(job.everySeconds * 1000, () => loop(job));
  });
}
async function begin() {
  if (stopping) return;
  const { rows } = await holder.query<{ ok: boolean }>('select pg_try_advisory_lock($1) as ok', [LOCK]);
  if (!rows[0]!.ok) {
    log.info('Un autre worker travaille déjà : en attente');
    return wait(15_000, () => void begin());
  }
  log.info({ jobs: jobs.length }, 'Worker démarré');
  for (const job of jobs) loop(job);
}
try {
  await holder.connect();
  await begin();
} catch (e) {
  log.fatal(e);
  await stop(1);
}
