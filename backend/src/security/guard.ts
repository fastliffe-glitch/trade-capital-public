import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import { AppError, forbidden, unauthorized } from '../errors.js';
import { cookieName, readSession, type CurrentUser, type Role } from './sessions.js';

declare module 'fastify' {
  interface FastifyRequest {
    user: CurrentUser | null;
  }
}

export function registerGuard(app: FastifyInstance, db: Db, config: Config) {
  const allowed = new Set(config.CORS_ORIGINS);
  app.decorateRequest('user', null);

  // Protection CSRF : une requête qui modifie des données doit venir d'un site autorisé.
  app.addHook('onRequest', async (req) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return;
    const origin = req.headers.origin;
    if (origin ? !allowed.has(origin) : req.cookies[cookieName(config)] !== undefined) throw new AppError(403, 'origine_refusee', "Cette demande vient d'un site non autorisé.");
  });

  const signedIn = async (req: FastifyRequest) => {
    req.user = await readSession(db, config, req.cookies[cookieName(config)]);
    if (!req.user) throw unauthorized();
  };
  const allow = (...roles: Role[]) => [
    signedIn,
    async (req: FastifyRequest) => {
      if (!roles.includes(me(req).role)) throw forbidden();
    },
  ];
  return { signedIn, allow };
}
export type Guard = ReturnType<typeof registerGuard>;

export function me(req: FastifyRequest): CurrentUser {
  if (!req.user) throw unauthorized();
  return req.user;
}
