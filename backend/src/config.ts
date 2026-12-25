import { z } from 'zod';

const entier = (min: number, max: number, defaut: number) => z.coerce.number().int().min(min).max(max).default(defaut);

const origine = z.string().refine((v) => {
  try {
    const u = new URL(v);
    return u.origin === v && (u.protocol === 'https:' || u.protocol === 'http:');
  } catch {
    return false;
  }
}, 'Chaque origine doit ressembler à https://exemple.fr, sans chemin ni *');

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    HOST: z.string().default('127.0.0.1'),
    PORT: entier(0, 65535, 3000),
    DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, 'Adresse PostgreSQL attendue'),
    DATABASE_POOL_MAX: entier(1, 100, 10),
    CORS_ORIGINS: z
      .string()
      .transform((v) => v.split(',').map((o) => o.trim()).filter(Boolean))
      .pipe(z.array(origine).min(1)),
    TRUST_PROXY: entier(0, 5, 0),
    SESSION_TTL_HOURS: entier(1, 720, 168),
    SESSION_IDLE_MINUTES: entier(5, 43200, 1440),
    STAFF_SESSION_TTL_HOURS: entier(1, 24, 8),
    RATE_LIMIT_PER_MINUTE: entier(1, 10000, 120),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'silent']).default('info'),
  })
  .superRefine((c, ctx) => {
    if (c.NODE_ENV !== 'production') return;
    if (c.CORS_ORIGINS.some((o) => !o.startsWith('https://')))
      ctx.addIssue({ code: 'custom', path: ['CORS_ORIGINS'], message: 'https est obligatoire en production' });
    if (c.DATABASE_URL.includes('changer_ce_mot_de_passe'))
      ctx.addIssue({ code: 'custom', path: ['DATABASE_URL'], message: "Le mot de passe d'exemple est interdit en production" });
  });

export type Config = z.infer<typeof schema>;

/** Lit et vérifie la configuration. Les messages d'erreur ne contiennent jamais les valeurs. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const r = schema.safeParse(env);
  if (r.success) return r.data;
  throw new Error('Configuration invalide :\n' + r.error.issues.map((i) => `- ${i.path.join('.')} : ${i.message}`).join('\n'));
}
