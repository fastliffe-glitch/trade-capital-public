import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { connect } from '../src/db/client.js';
import { users } from '../src/db/schema.js';

export const ORIGIN = 'http://localhost:8000';
export const { db, pool, close } = connect(process.env.TEST_DATABASE_URL!, 8);

export const makeConfig = (over: Record<string, string> = {}) =>
  loadConfig({ NODE_ENV: 'test', DATABASE_URL: process.env.TEST_DATABASE_URL, CORS_ORIGINS: ORIGIN, LOG_LEVEL: 'silent', RATE_LIMIT_PER_MINUTE: '10000', TRUST_PROXY: '1', ...over });
export const makeApp = (over?: Record<string, string>) => buildApp(makeConfig(over), db);

export const PASSWORD = 'phrase-de-test-9f2k';
let n = 0;
export const newEmail = () => `test-${randomBytes(4).toString('hex')}-${n++}@exemple.fr`;
/** Une adresse IP différente par appel, pour ne pas mélanger les limites entre les tests. */
export const newIp = () => `10.${(n++ >> 8) & 255}.${n & 255}.${randomBytes(1)[0]}`;

interface Call {
  method?: 'GET' | 'POST' | 'PATCH' | 'OPTIONS';
  body?: unknown;
  cookie?: string | undefined;
  origin?: string | null;
  ip?: string;
  headers?: Record<string, string>;
}
export async function call(app: FastifyInstance, url: string, c: Call = {}) {
  const res = await app.inject({
    method: c.method ?? (c.body === undefined ? 'GET' : 'POST'),
    url,
    headers: { 'x-forwarded-for': c.ip ?? newIp(), ...(c.origin === null ? {} : { origin: c.origin ?? ORIGIN }), ...(c.cookie && { cookie: c.cookie }), ...c.headers },
    ...(c.body !== undefined && { payload: c.body as object }),
  });
  const set = res.cookies.find((k) => k.name.endsWith('tc_session'));
  return { status: res.statusCode, json: res.body ? res.json() : undefined, headers: res.headers, setCookie: set, cookie: set?.value ? `${set.name}=${set.value}` : undefined, raw: res.body };
}

/** Inscrit un utilisateur par l'API, change son rôle si besoin, puis le connecte. */
export async function signUp(app: FastifyInstance, role: 'trader' | 'support' | 'admin' = 'trader') {
  const email = newEmail();
  const r = await call(app, '/v1/auth/register', { body: { email, password: PASSWORD, displayName: 'Personne Test', ageConfirmed: true } });
  if (r.status !== 201) throw new Error(r.raw);
  const id = r.json.user.id as string;
  if (role === 'trader') return { id, email, cookie: r.cookie! };
  await db.update(users).set({ role }).where(eq(users.id, id));
  const l = await call(app, '/v1/auth/login', { body: { email, password: PASSWORD } });
  return { id, email, cookie: l.cookie! };
}
