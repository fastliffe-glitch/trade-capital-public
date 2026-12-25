import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { createContext, type Context } from '../src/context.js';
import { loadConfig } from '../src/config.js';
import { connect } from '../src/db/client.js';
import { users } from '../src/db/schema.js';
import { SimulatedMarket, type Instrument, type Quote } from '../src/trading/market.js';

export const ORIGIN = 'http://localhost:8000';
export const { db, pool, close } = connect(process.env.TEST_DATABASE_URL!, 8);

export const makeConfig = (over: Record<string, string> = {}) =>
  loadConfig({ NODE_ENV: 'test', DATABASE_URL: process.env.TEST_DATABASE_URL, CORS_ORIGINS: ORIGIN, LOG_LEVEL: 'silent', RATE_LIMIT_PER_MINUTE: '10000', TRUST_PROXY: '1', PUBLIC_URL: ORIGIN, APP_SECRETS: 'secret-de-test-secret-de-test-secret', SIMULATOR_SEED: 'graine-de-test-graine', ...over });
export const makeApp = (over?: Record<string, string>, services?: Partial<Context>) => buildApp(makeConfig(over), db, services);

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
  await db.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, id));
  if (role === 'trader') return { id, email, cookie: r.cookie! };
  await db.update(users).set({ role }).where(eq(users.id, id));
  const l = await call(app, '/v1/auth/login', { body: { email, password: PASSWORD } });
  return { id, email, cookie: l.cookie! };
}

/** Marché dont le test choisit les prix, sans écart entre achat et vente. */
export class FakeMarket extends SimulatedMarket {
  prices: Record<string, number> = { EURUSD: 1.1, XAUUSD: 3000, INDEX: 20_000, BTCUSD: 90_000 };
  constructor() {
    super('graine-de-test');
  }
  override quote(i: Instrument): Quote {
    return { bid: this.prices[i.symbol]!, ask: this.prices[i.symbol]! };
  }
}

/** Application prête à vendre en test : bac à sable de paiement, marché choisi et horloge déplaçable. */
export async function makeShop(over: Record<string, string> = {}, services: Partial<Context> = {}) {
  const market = new FakeMarket();
  const clock = { offset: 0 };
  const now = () => Date.now() + clock.offset;
  const config = makeConfig({ SALES_OPEN: 'true', CONTEST_OPEN: 'true', PAYMENT_PROVIDER: 'sandbox', ...over });
  const ctx = { ...createContext(config, db), market, now, ...services };
  const app = await buildApp(config, db, ctx);
  return { app, ctx, market, clock, config };
}
export type Shop = Awaited<ReturnType<typeof makeShop>>;

export const billing = { firstName: 'Camille', lastName: 'Test', address: '1 rue du Test', postalCode: '75001', city: 'Paris', country: 'FR' };
export const checkoutBody = { method: 'carte', platform: 'simulateur', billing, acceptTerms: true, understandSimulated: true, earlyStart: true };

/** Achète par le parcours complet : brouillon, page de paiement, notification signée. */
export async function buy(s: Shop, cookie: string, offer = 'deux-10000', extra: object = {}) {
  const o = await call(s.app, '/v1/orders', { cookie, body: { offer } });
  if (o.status !== 201) throw new Error(o.raw);
  const id = o.json.order.id as string;
  const c = await call(s.app, `/v1/orders/${id}/checkout`, { cookie, body: { ...checkoutBody, ...extra } });
  if (c.status !== 200) throw new Error(c.raw);
  if (c.json.url.includes('/v1/sandbox/pay/')) await pay(s, c.json.url);
  const after = await call(s.app, `/v1/orders/${id}`, { cookie });
  return { id, url: c.json.url as string, status: after.json.order.status as string, accountId: after.json.accountId as string | null };
}
export const pay = (s: Shop, url: string, resultat = 'ok') => s.app.inject({ method: 'POST', url: new URL(url).pathname, headers: { origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': newIp() }, payload: `resultat=${resultat}` });

/** Ouvre puis ferme une position avec le résultat voulu, en dollars. 1 lot EUR/USD vaut 100 000 $ par point. */
export async function trade(s: Shop, cookie: string, accountId: string, dollars: number) {
  const start = s.market.prices.EURUSD!;
  s.clock.offset += 2000;
  const p = await call(s.app, `/v1/accounts/${accountId}/positions`, { cookie, body: { symbol: 'EURUSD', side: 'buy', lots: 1 } });
  if (p.status !== 201) throw new Error(p.raw);
  s.market.prices.EURUSD = start + dollars / 100_000;
  s.clock.offset += 2000;
  const c = await call(s.app, `/v1/accounts/${accountId}/positions/${p.json.position.id}/close`, { method: 'POST', cookie });
  s.market.prices.EURUSD = start;
  return c;
}
export const DAY = 86_400_000;
export const account = async (s: Shop, cookie: string, id: string) => (await call(s.app, `/v1/accounts/${id}`, { cookie })).json;
