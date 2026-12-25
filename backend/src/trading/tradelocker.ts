import { z } from 'zod';

// Client de l'API publique de TradeLocker, écrit d'après https://public-api.tradelocker.com
// et le client officiel https://github.com/TradeLocker/tradelocker-python.
// Lecture d'un compte de démonstration, et fermeture des positions en cas de violation.
// La création des comptes demande la « Brand API », donc un contrat : elle n'existe pas ici.

export class PlatformError extends Error {
  constructor(message: string, readonly retryable: boolean) {
    super(message);
  }
}

export interface PlatformAccount {
  id: string;
  accNum: number;
}
export interface PlatformPosition {
  externalId: string;
  symbol: string;
  side: 'buy' | 'sell';
  lots: number;
  openPrice: number;
  openedAt: Date;
  stopLoss: number | null;
  takeProfit: number | null;
}
export interface PlatformOrder {
  externalId: string;
  symbol: string;
  side: 'buy' | 'sell';
  type: string;
  lots: number;
  price: number | null;
  status: string;
  positionId: string | null;
  createdAt: Date;
}
export interface Snapshot {
  balanceCents: number;
  equityCents: number;
  positions: PlatformPosition[];
  orders: PlatformOrder[];
}

const columns = z.object({ columns: z.array(z.object({ id: z.string() })) });
const configSchema = z.object({ d: z.object({ positionsConfig: columns, ordersConfig: columns, ordersHistoryConfig: columns, accountDetailsConfig: columns }) });
const tokenSchema = z.object({ accessToken: z.string().min(1), refreshToken: z.string().min(1), expireDate: z.string().optional() });
const accountsSchema = z.object({ accounts: z.array(z.object({ id: z.coerce.string(), accNum: z.coerce.number().int(), name: z.string().optional(), currency: z.string().optional() })) });
const cell = z.union([z.string(), z.number(), z.boolean(), z.null()]);
type Row = Record<string, string | number | boolean | null>;

interface Options {
  baseUrl: string;
  email: string;
  password: string;
  server: string;
  developerKey?: string | undefined;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<unknown>;
  timeoutMs?: number;
}

const num = (v: unknown): number | null => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) || Number(v) === 0 ? null : Number(v));

export class TradeLocker {
  private tokens: { access: string; refresh: string; expires: number } | null = null;
  private login: Promise<void> | null = null;
  private columns: Record<'positions' | 'orders' | 'ordersHistory' | 'state', string[]> | null = null;
  private symbols = new Map<string, string>();
  constructor(private readonly o: Options) {}

  /** Comptes de démonstration visibles avec cet identifiant. */
  async listAccounts() {
    return accountsSchema.parse(await this.call('GET', '/auth/jwt/all-accounts')).accounts;
  }

  async snapshot(a: PlatformAccount): Promise<Snapshot> {
    const names = await this.columnNames(a);
    const path = `/trade/accounts/${encodeURIComponent(a.id)}`;
    const [state, pos, orders, history] = [await this.trade(a, `${path}/state`), await this.trade(a, `${path}/positions`), await this.trade(a, `${path}/orders`), await this.trade(a, `${path}/ordersHistory`)];
    const details = this.row(names.state, z.object({ d: z.object({ accountDetailsData: z.array(cell) }) }).parse(state).d.accountDetailsData);
    // projectedBalance est le solde avec le résultat des positions ouvertes.
    const balance = z.number().parse(details.balance);
    const equity = z.number().parse(details.projectedBalance);
    const list = (raw: unknown, key: string, cols: string[]) => z.object({ d: z.record(z.string(), z.unknown()) }).transform((x) => z.array(z.array(cell)).parse(x.d[key])).parse(raw).map((r) => this.row(cols, r));
    const positionRows = list(pos, 'positions', names.positions);
    const orderRows = [...list(orders, 'orders', names.orders), ...list(history, 'ordersHistory', names.ordersHistory)];
    if ([...positionRows, ...orderRows].some((r) => !this.symbols.has(String(r.tradableInstrumentId)))) await this.loadSymbols(a);
    const symbol = (r: Row) => this.symbols.get(String(r.tradableInstrumentId)) ?? `#${r.tradableInstrumentId}`;
    const levels = new Map(orderRows.map((r) => [String(r.id), num(r.stopPrice) ?? num(r.price)]));
    const side = (v: unknown) => z.enum(['buy', 'sell']).parse(String(v).toLowerCase());
    return {
      balanceCents: Math.round(balance * 100),
      equityCents: Math.round(equity * 100),
      positions: positionRows.map((r) => ({ externalId: String(r.id), symbol: symbol(r), side: side(r.side), lots: Number(r.qty), openPrice: Number(r.avgPrice), openedAt: new Date(Number(r.openDate)), stopLoss: levels.get(String(r.stopLossId)) ?? null, takeProfit: levels.get(String(r.takeProfitId)) ?? null })),
      orders: orderRows.map((r) => ({ externalId: String(r.id), symbol: symbol(r), side: side(r.side), type: String(r.type), lots: Number(r.qty), price: num(r.avgPrice) ?? num(r.price) ?? num(r.stopPrice), status: String(r.status), positionId: r.positionId && r.positionId !== '0' ? String(r.positionId) : null, createdAt: new Date(Number(r.createdDate)) })),
    };
  }

  /** Annule les ordres et demande la fermeture. TradeLocker ne garantit pas qu'elle soit immédiate : l'appelant doit vérifier. */
  async closeAll(a: PlatformAccount) {
    const path = `/trade/accounts/${encodeURIComponent(a.id)}`;
    await this.trade(a, `${path}/orders`, 'DELETE');
    await this.trade(a, `${path}/positions`, 'DELETE');
  }

  private row(cols: string[], values: Array<string | number | boolean | null>): Row {
    return Object.fromEntries(cols.map((c, i) => [c, values[i] ?? null]));
  }
  private async columnNames(a: PlatformAccount) {
    if (this.columns) return this.columns;
    const { d } = configSchema.parse(await this.trade(a, '/trade/config'));
    const ids = (x: z.infer<typeof columns>) => x.columns.map((c) => c.id);
    return (this.columns = { positions: ids(d.positionsConfig), orders: ids(d.ordersConfig), ordersHistory: ids(d.ordersHistoryConfig), state: ids(d.accountDetailsConfig) });
  }
  private async loadSymbols(a: PlatformAccount) {
    const raw = await this.trade(a, `/trade/accounts/${encodeURIComponent(a.id)}/instruments`);
    const list = z.object({ d: z.object({ instruments: z.array(z.object({ tradableInstrumentId: z.coerce.string(), name: z.string() })) }) }).parse(raw).d.instruments;
    for (const i of list) this.symbols.set(i.tradableInstrumentId, i.name);
  }
  private trade = (a: PlatformAccount, path: string, method: 'GET' | 'DELETE' = 'GET') => this.call(method, path, { accNum: String(a.accNum) });

  private async signIn(): Promise<void> {
    const body = this.tokens ? { refreshToken: this.tokens.refresh } : { email: this.o.email, password: this.o.password, server: this.o.server };
    try {
      const t = tokenSchema.parse(await this.send('POST', this.tokens ? '/auth/jwt/refresh' : '/auth/jwt/token', {}, body));
      const until = t.expireDate ? Date.parse(t.expireDate) : NaN;
      this.tokens = { access: t.accessToken, refresh: t.refreshToken, expires: Number.isFinite(until) ? until : Date.now() + 10 * 60_000 };
    } catch (e) {
      // Un jeton de renouvellement refusé : on repart du mot de passe au prochain essai.
      if (this.tokens) {
        this.tokens = null;
        return this.signIn();
      }
      throw e;
    }
  }
  private async call(method: string, path: string, headers: Record<string, string> = {}): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      if (!this.tokens || this.tokens.expires - Date.now() < 60_000) await (this.login ??= this.signIn().finally(() => (this.login = null)));
      try {
        return await this.send(method, path, { ...headers, authorization: `Bearer ${this.tokens!.access}` });
      } catch (e) {
        if (e instanceof HttpError && e.status === 401 && attempt === 0) {
          this.tokens!.expires = 0;
          continue;
        }
        throw e;
      }
    }
  }
  /** Une requête, réessayée jusqu'à trois fois si la panne peut passer : réseau, 429 ou 5xx. */
  private async send(method: string, path: string, headers: Record<string, string>, body?: object): Promise<unknown> {
    const sleep = this.o.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
    for (let attempt = 0; ; attempt++) {
      let error: PlatformError;
      try {
        const res = await (this.o.fetch ?? fetch)(this.o.baseUrl + path, {
          method,
          headers: { accept: 'application/json', ...(body && { 'content-type': 'application/json' }), ...(this.o.developerKey && { 'developer-api-key': this.o.developerKey }), ...headers },
          ...(body && { body: JSON.stringify(body) }),
          signal: AbortSignal.timeout(this.o.timeoutMs ?? 10_000),
        });
        if (res.ok) {
          const json = (await res.json()) as { s?: string; errmsg?: string };
          if (json.s === 'error') throw new PlatformError(`TradeLocker refuse la demande : ${json.errmsg ?? 'sans détail'}`, false);
          return json;
        }
        error = new HttpError(res.status, path.split('?')[0]!);
      } catch (e) {
        if (e instanceof PlatformError) throw e;
        error = new PlatformError(`TradeLocker ne répond pas : ${e instanceof Error ? e.name : 'erreur'}`, true);
      }
      if (!error.retryable || attempt >= 2) throw error;
      await sleep(500 * 3 ** attempt);
    }
  }
}

class HttpError extends PlatformError {
  constructor(readonly status: number, path: string) {
    super(`TradeLocker a répondu ${status} sur ${path}`, status === 429 || status >= 500);
  }
}
