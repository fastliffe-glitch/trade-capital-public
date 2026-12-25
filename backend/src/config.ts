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

const liste = z.string().default('').transform((v) => v.split(',').map((x) => x.trim()).filter(Boolean));
const vide = (v: unknown) => (v === '' ? undefined : v);
const facultatif = z.preprocess(vide, z.string().optional());
const oui = (defaut?: boolean) => z.preprocess(vide, defaut === undefined ? z.stringbool().optional() : z.stringbool().default(defaut));

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    /** staging utilise NODE_ENV=production, avec un paiement de test. */
    APP_ENV: z.preprocess(vide, z.enum(['development', 'staging', 'production']).optional()),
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
    RATE_LIMIT_PER_MINUTE: entier(1, 10000, 300),
    /** Adresse publique du site, utilisée dans les e-mails et après un paiement. */
    PUBLIC_URL: origine.default('http://localhost:3000'),
    /** Dossier du site à servir. Vide en production si un autre serveur s'en charge. */
    SITE_DIR: facultatif,
    /** Clés de chiffrement. La première chiffre, toutes déchiffrent : c'est ce qui permet la rotation. */
    APP_SECRETS: liste.pipe(z.array(z.string().min(32, 'Au moins 32 caractères')).min(1, 'Une clé au moins')),
    STAFF_2FA_REQUIRED: oui(),
    SIMULATOR_SEED: z.string().min(16, 'Au moins 16 caractères'),
    MAIL_PROVIDER: z.enum(['none', 'file', 'smtp']).default('none'),
    MAIL_FROM: z.string().default('Trade Capital <no-reply@exemple.fr>'),
    MAIL_DIR: z.string().default('.mails'),
    SMTP_URL: facultatif,
    ADMIN_ALERT_EMAIL: z.preprocess(vide, z.email().optional()),
    SALES_OPEN: oui(false),
    CONTEST_OPEN: oui(false),
    PAYMENT_PROVIDER: z.enum(['none', 'sandbox', 'stripe']).default('none'),
    STRIPE_SECRET_KEY: facultatif,
    STRIPE_WEBHOOK_SECRET: facultatif,
    /** NOWPayments : leur serveur de test seulement. Les deux écritures existent dans leurs documentations. */
    NOWPAYMENTS_URL: z.enum(['https://api-sandbox.nowpayments.io/v1', 'https://api.sandbox.nowpayments.io/v1'], 'Seul le serveur de test est permis').default('https://api-sandbox.nowpayments.io/v1'),
    NOWPAYMENTS_API_KEY: facultatif,
    NOWPAYMENTS_IPN_SECRET: facultatif,
    TERMS_VERSION: z.string().default('projet-2026-12'),
    BLOCKED_COUNTRIES: liste,
    SELLER_NAME: z.string().default(''),
    SELLER_ADDRESS: z.string().default(''),
    SELLER_ID: z.string().default(''),
    SELLER_VAT: z.string().default(''),
    /** Mentions légales affichées sur le site. Obligatoires dès que le site est public. */
    CONTACT_EMAIL: z.preprocess(vide, z.email().optional()),
    CONTACT_PHONE: z.string().default(''),
    PUBLICATION_DIRECTOR: z.string().default(''),
    /** Nom, adresse et téléphone de l'hébergeur. */
    HOST_DETAILS: z.string().default(''),
    /** Entreprise qui envoie les e-mails, citée dans la page de confidentialité. */
    MAIL_SERVICE: z.string().default(''),
    TRADELOCKER_URL: z.literal('https://demo.tradelocker.com/backend-api', 'Seul le serveur de démonstration est permis').default('https://demo.tradelocker.com/backend-api'),
    TRADELOCKER_EMAIL: facultatif,
    TRADELOCKER_PASSWORD: facultatif,
    TRADELOCKER_SERVER: facultatif,
    TRADELOCKER_DEVELOPER_KEY: facultatif,
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'silent']).default('info'),
  })
  .transform((c) => ({
    ...c,
    APP_ENV: c.APP_ENV ?? (c.NODE_ENV === 'production' ? ('production' as const) : ('development' as const)),
    STAFF_2FA_REQUIRED: c.STAFF_2FA_REQUIRED ?? c.NODE_ENV === 'production',
  }))
  .superRefine((c, ctx) => {
    const refuse = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
    if (c.MAIL_PROVIDER === 'smtp' && !c.SMTP_URL) refuse('SMTP_URL', 'Obligatoire avec MAIL_PROVIDER=smtp');
    if (c.PAYMENT_PROVIDER === 'stripe') {
      // Verrou volontaire : aucun paiement réel tant qu'un prestataire n'a pas donné son accord écrit.
      if (!/^(sk|rk)_test_/.test(c.STRIPE_SECRET_KEY ?? '')) refuse('STRIPE_SECRET_KEY', 'Seule une clé de test, sk_test_ ou rk_test_, est acceptée');
      if (!c.STRIPE_WEBHOOK_SECRET?.startsWith('whsec_')) refuse('STRIPE_WEBHOOK_SECRET', 'Doit commencer par whsec_');
    }
    if (c.NOWPAYMENTS_API_KEY && !c.NOWPAYMENTS_IPN_SECRET) refuse('NOWPAYMENTS_IPN_SECRET', 'Obligatoire avec NOWPAYMENTS_API_KEY');
    if (c.SALES_OPEN && c.PAYMENT_PROVIDER === 'none' && !c.NOWPAYMENTS_API_KEY) refuse('SALES_OPEN', 'Impossible sans prestataire de paiement');
    if (c.APP_ENV === 'production') {
      if (c.SALES_OPEN) refuse('SALES_OPEN', "Interdit en production : aucun prestataire réel n'est validé. Voir PRODUCTION_CHECKLIST.md");
      if (c.PAYMENT_PROVIDER !== 'none') refuse('PAYMENT_PROVIDER', 'Seuls des paiements de test existent : laisser none en production');
      if (c.NOWPAYMENTS_API_KEY) refuse('NOWPAYMENTS_API_KEY', 'Seul le bac à sable existe : laisser vide en production');
      for (const k of ['SELLER_NAME', 'SELLER_ADDRESS', 'CONTACT_EMAIL', 'CONTACT_PHONE', 'HOST_DETAILS', 'MAIL_SERVICE'] as const) if (!c[k]) refuse(k, 'Obligatoire : un site public doit dire qui le tient');
      if (c.CONTEST_OPEN) refuse('CONTEST_OPEN', 'Interdit en production avec le simulateur interne');
    }
    if ((c.APP_ENV === 'production') !== (c.NODE_ENV === 'production') && c.APP_ENV !== 'staging') refuse('APP_ENV', 'APP_ENV et NODE_ENV se contredisent');
    if (c.NODE_ENV !== 'production') return;
    // Un site de test peut écrire ses e-mails dans un dossier privé de la machine.
    if (c.MAIL_PROVIDER !== 'smtp' && !(c.APP_ENV === 'staging' && c.MAIL_PROVIDER === 'file')) refuse('MAIL_PROVIDER', 'smtp est obligatoire : sans e-mail, aucune adresse ne peut être vérifiée');
    if (!c.STAFF_2FA_REQUIRED) refuse('STAFF_2FA_REQUIRED', "La double authentification de l'équipe est obligatoire");
    if (!c.PUBLIC_URL.startsWith('https://')) refuse('PUBLIC_URL', 'https est obligatoire en production');
    if ([...c.APP_SECRETS, c.SIMULATOR_SEED].some((s) => s.includes('remplacer'))) refuse('APP_SECRETS', "Les valeurs d'exemple sont interdites en production");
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
