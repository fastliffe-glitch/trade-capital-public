import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import { sql } from 'drizzle-orm';
import Fastify from 'fastify';
import { randomUUID } from 'node:crypto';
import type { Config } from './config.js';
import { createContext, type Context } from './context.js';
import type { Db } from './db/client.js';
import { openapi } from './docs.js';
import { registerErrorHandling } from './errors.js';
import { workerAlive } from './jobs/index.js';
import { accountRoutes } from './modules/accounts.js';
import { adminRoutes } from './modules/admin.js';
import { authRoutes } from './modules/auth.js';
import { catalogRoutes } from './modules/catalog.js';
import { memberRoutes } from './modules/member.js';
import { orderRoutes } from './modules/orders.js';
import { paymentRoutes } from './modules/payments.js';
import { privacyRoutes } from './modules/privacy.js';
import { serveSite } from './modules/site.js';
import { registerGuard } from './security/guard.js';

/** over : remplace un service, pour les tests seulement. */
export async function buildApp(config: Config, db: Db, over: Partial<Context> = {}) {
  const ctx: Context = { ...createContext(config, db), ...over };
  const app = Fastify({
    logger: { level: config.LOG_LEVEL, base: { service: 'api' }, redact: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]'] },
    // L'adresse IP transmise n'est crue que si elle passe par nos proxys.
    trustProxy: config.TRUST_PROXY > 0 ? (_address, hop) => hop < config.TRUST_PROXY : false,
    bodyLimit: 32 * 1024,
    requestTimeout: 15_000,
    genReqId: () => randomUUID(),
  });
  registerErrorHandling(app);

  await app.register(helmet, { contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } }, hsts: config.NODE_ENV === 'production' ? { maxAge: 31_536_000 } : false });
  await app.register(cors, { origin: config.CORS_ORIGINS, credentials: true, methods: ['GET', 'POST', 'PATCH'], allowedHeaders: ['content-type'], maxAge: 600 });
  await app.register(rateLimit, { global: true, max: config.RATE_LIMIT_PER_MINUTE, timeWindow: '1 minute' });
  await app.register(cookie);
  const guard = registerGuard(app, db, config);

  // Les réponses de l'API contiennent des données personnelles : aucun cache.
  app.addHook('onSend', async (req, reply) => {
    if (req.url.startsWith('/v1/') || req.url.startsWith('/health/')) reply.header('cache-control', 'no-store');
  });

  app.get('/health/live', { config: { rateLimit: false } }, async () => ({ status: 'ok' }));
  app.get('/health/ready', async (req, reply) => {
    try {
      await db.execute(sql`select 1`);
      return { status: 'ok' };
    } catch (err) {
      req.log.error({ err }, 'Base de données indisponible');
      return reply.status(503).send({ status: 'indisponible' });
    }
  });
  app.get('/health/worker', async (req, reply) => {
    const ok = await workerAlive(ctx).catch((err: unknown) => (req.log.error({ err }, 'État du worker illisible'), false));
    return reply.status(ok ? 200 : 503).send({ status: ok ? 'ok' : 'indisponible' });
  });
  app.get('/v1/openapi.json', async () => openapi(config.PUBLIC_URL));

  authRoutes(app, db, config, guard);
  catalogRoutes(app, ctx);
  accountRoutes(app, ctx, guard);
  orderRoutes(app, ctx, guard);
  paymentRoutes(app, ctx);
  memberRoutes(app, ctx, guard);
  privacyRoutes(app, ctx, guard);
  adminRoutes(app, ctx, guard);
  serveSite(app, ctx);
  return app;
}
