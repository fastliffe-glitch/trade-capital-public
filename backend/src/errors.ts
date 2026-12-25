import type { FastifyError, FastifyInstance } from 'fastify';
import { z } from 'zod';

/** Erreur prévue : son message peut être montré au client. */
export class AppError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export const unauthorized = () => new AppError(401, 'non_connecte', 'Connectez-vous pour continuer.');
export const forbidden = () => new AppError(403, 'acces_interdit', "Vous n'avez pas accès à cette action.");
export const notFound = () => new AppError(404, 'introuvable', 'Élément introuvable.');
export const tooMany = () => new AppError(429, 'trop_de_demandes', 'Trop de demandes. Réessayez plus tard.');

/** Vérifie une entrée. Le détail donne le champ et la raison, jamais la valeur reçue. */
export function parse<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const r = schema.safeParse(input);
  if (r.success) return r.data;
  throw new AppError(400, 'donnees_invalides', 'Certaines informations sont invalides.', r.error.issues.map((i) => ({ champ: i.path.join('.'), message: i.message })));
}

/** Nom de la contrainte PostgreSQL d'unicité violée, sinon undefined. */
export function uniqueViolation(e: unknown): string | undefined {
  for (let x = e as { code?: string; constraint?: string; cause?: unknown } | undefined; x; x = x.cause as typeof x) if (x.code === '23505') return x.constraint ?? '';
  return undefined;
}

export function registerErrorHandling(app: FastifyInstance) {
  app.setErrorHandler((e: FastifyError | AppError, req, reply) => {
    // Nos propres erreurs gardent leur code, par exemple 502 si le prestataire est en panne.
    const status = e instanceof AppError || (e.statusCode && e.statusCode >= 400 && e.statusCode < 500) ? e.statusCode! : 500;
    if (status === 500) req.log.error({ err: e }, 'Erreur interne');
    const known = e instanceof AppError;
    const code = known ? e.code : status === 500 ? 'erreur_interne' : status === 429 ? 'trop_de_demandes' : 'demande_invalide';
    const message = known ? e.message : status === 500 ? 'Une erreur est survenue.' : status === 429 ? tooMany().message : 'La demande est invalide.';
    return reply.status(status).send({ error: { code, message, details: known ? e.details : undefined, requestId: req.id } });
  });
  app.setNotFoundHandler((req, reply) => reply.status(404).send({ error: { code: 'introuvable', message: 'Adresse inconnue.', requestId: req.id } }));
}
