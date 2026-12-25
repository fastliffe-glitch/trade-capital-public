import fastifyStatic from '@fastify/static';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import type { Context } from '../context.js';
import { pageViews } from '../db/schema.js';
import { parse } from '../errors.js';

const visitBody = z.strictObject({ page: z.enum(['accueil', 'formules', 'essai', 'concours', 'vip', 'parrainage', 'commande', 'aide', 'legal', 'espace']) });

/** Compteur de visites, et le site lui-même si SITE_DIR est donné. */
export function serveSite(app: FastifyInstance, ctx: Context) {
  app.post('/v1/visits', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { page } = parse(visitBody, req.body);
    await ctx.db.insert(pageViews).values({ day: sql`current_date`, page, views: 1 }).onConflictDoUpdate({ target: [pageViews.day, pageViews.page], set: { views: sql`${pageViews.views} + 1` } });
    return reply.status(204).send();
  });

  if (!ctx.config.SITE_DIR) return;
  const root = resolve(ctx.config.SITE_DIR);
  // Seuls nos scripts s'exécutent : ceux du site, et les blocs écrits dans les pages, reconnus par leur empreinte.
  const inline = readdirSync(root)
    .filter((f) => f.endsWith('.html'))
    .flatMap((f) => [...readFileSync(join(root, f), 'utf8').matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => `'sha256-${createHash('sha256').update(m[1]!).digest('base64')}'`));
  const csp = ["default-src 'none'", `script-src 'self' ${[...new Set(inline)].join(' ')}`.trim(), "style-src 'self' 'unsafe-inline'", "font-src 'self'", "img-src 'self' data:", "connect-src 'self'", "form-action 'self'", "base-uri 'none'", "frame-ancestors 'none'"].join('; ');

  // Remplace le env.js du dépôt : le site sait alors que l'API répond à la même adresse.
  const c = ctx.config;
  const enLigne = c.APP_ENV === 'production';
  const editeur = { nom: c.SELLER_NAME, adresse: c.SELLER_ADDRESS, immatriculation: c.SELLER_ID, tva: c.SELLER_VAT, email: c.CONTACT_EMAIL ?? '', telephone: c.CONTACT_PHONE, directeur: c.PUBLICATION_DIRECTOR || c.SELLER_NAME, hebergeur: c.HOST_DETAILS, courrier: c.MAIL_SERVICE };
  // Écrit dans un fichier de script : « < » est codé pour ne jamais fermer une balise.
  const env = `window.TC_ENV=${JSON.stringify({ api: '', test: !enLigne, environment: c.APP_ENV, enLigne, ventes: c.SALES_OPEN, concours: c.CONTEST_OPEN, editeur }).replaceAll('<', '\\u003c')};\n`;
  app.get('/env.js', async (_req, reply) => reply.header('content-type', 'text/javascript; charset=utf-8').header('cache-control', 'no-cache').send(env));
  void app.register(fastifyStatic, {
    root,
    allowedPath: (path) => path !== '/env.js' && /^\/([\w-]+\.(html|css|js|webp|png|svg|ico|txt|woff2))?$/.test(path),
    setHeaders: (res, path) => {
      res.header('content-security-policy', csp);
      // Une version de test ne doit pas apparaître dans les moteurs de recherche.
      if (ctx.config.APP_ENV !== 'production') res.header('x-robots-tag', 'noindex');
      res.header('cache-control', /\.(webp|png|svg|ico|woff2)$/.test(path) ? 'public, max-age=86400' : 'no-cache');
    },
  });
}
export const siteBodies = { visitBody };
