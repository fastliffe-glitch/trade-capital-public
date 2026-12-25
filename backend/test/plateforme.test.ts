import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { accountEvents, positions, simulatedAccounts, tradingOrders } from '../src/db/schema.js';
import { syncTradeLocker } from '../src/trading/sync.js';
import { TradeLocker } from '../src/trading/tradelocker.js';
import { account, buy, call, close, DAY, db, makeShop, signUp, type Shop } from './helpers.js';

// Faux serveur TradeLocker, d'après la documentation publique. Il prouve notre code, pas la vraie connexion :
// celle-ci reste à essayer avec un identifiant de démonstration.
const cols = (...ids: string[]) => ({ columns: ids.map((id) => ({ id })) });
const orderCols = ['id', 'tradableInstrumentId', 'routeId', 'qty', 'side', 'type', 'status', 'filledQty', 'avgPrice', 'price', 'stopPrice', 'validity', 'expireDate', 'createdDate', 'lastModified', 'isOpen', 'positionId'];
const state = { balance: 10_000, equity: 10_000, positions: [] as unknown[][], history: [] as unknown[][], down: 0, status: 503, closed: 0, logins: 0, refreshes: 0, refuseRefresh: false, valid: new Set<string>() };
let server: Server, s: Shop, admin: Awaited<ReturnType<typeof signUp>>;

beforeAll(async () => {
  server = createServer((req, res) => {
    const send = (code: number, body: unknown) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      if (state.down > 0) return state.down--, send(state.status, { s: 'error' });
      const url = req.url!;
      const token = () => {
        const t = `jeton-${Math.random()}`;
        state.valid.add(t);
        return send(201, { accessToken: t, refreshToken: 'renouvellement', expireDate: new Date(Date.now() + 3_600_000).toISOString() });
      };
      if (url === '/auth/jwt/token') return state.logins++, JSON.parse(raw).password === 'mdp' ? token() : send(401, {});
      if (url === '/auth/jwt/refresh') return state.refreshes++, state.refuseRefresh ? send(401, {}) : token();
      if (!state.valid.has((req.headers.authorization ?? '').replace('Bearer ', ''))) return send(401, {});
      if (url === '/auth/jwt/all-accounts') return send(200, { accounts: [{ id: '777', accNum: '1', name: 'Demo', currency: 'USD' }] });
      if (req.headers.accnum !== '1') return send(400, {});
      if (url === '/trade/config') return send(200, { s: 'ok', d: { positionsConfig: cols('id', 'tradableInstrumentId', 'routeId', 'side', 'qty', 'avgPrice', 'stopLossId', 'takeProfitId', 'openDate', 'unrealizedPl', 'strategyId'), ordersConfig: cols(...orderCols), ordersHistoryConfig: cols(...orderCols), accountDetailsConfig: cols('balance', 'projectedBalance', 'availableFunds') } });
      const path = url.replace(/^\/trade\/accounts\/777\//, '');
      if (req.method === 'DELETE') return path === 'positions' && (state.closed++, (state.positions = [])), send(200, { s: 'ok' });
      if (path === 'state') return send(200, { s: 'ok', d: { accountDetailsData: [state.balance, state.equity, state.equity] } });
      if (path === 'positions') return send(200, { s: 'ok', d: { positions: state.positions } });
      if (path === 'orders') return send(200, { s: 'ok', d: { orders: [] } });
      if (path === 'ordersHistory') return send(200, { s: 'ok', d: { ordersHistory: state.history } });
      if (path === 'instruments') return send(200, { s: 'ok', d: { instruments: [{ tradableInstrumentId: 278, name: 'EURUSD' }] } });
      return send(404, {});
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  s = await makeShop({}, { tradelocker: client() });
  admin = await signUp(s.app, 'admin');
});
afterAll(async () => (await s.app.close(), await close(), server.close()));
beforeEach(() => void Object.assign(state, { balance: 10_000, equity: 10_000, positions: [], history: [], down: 0, status: 503, closed: 0, refuseRefresh: false }));

const client = (password = 'mdp') => new TradeLocker({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, email: 'demo@exemple.fr', password, server: 'DEMO', sleep: async () => undefined, timeoutMs: 2000 });
const position = (id: string, at = Date.now(), qty = 1) => [id, 278, 1, 'buy', qty, 1.1, null, null, String(at), 0, null];
const filled = (id: string, positionId: string, side: string, price: number, at: number) => [id, 278, 1, 1, side, 'market', 'Filled', 1, price, 0, 0, 'IOC', null, String(at), String(at), false, positionId];

/** Un challenge vendu sur TradeLocker, relié par un administrateur. */
async function linked() {
  await db.update(simulatedAccounts).set({ platformAccountId: null, status: 'closed', statusReason: 'admin', closedAt: new Date(), platformMeta: { accNum: 1, server: '', stopped: true } }).where(eq(simulatedAccounts.platform, 'tradelocker'));
  const u = await signUp(s.app);
  const { accountId } = await buy(s, u.cookie, 'deux-10000', { platform: 'tradelocker' });
  const before = await account(s, u.cookie, accountId!);
  const link = (body: object = {}) => call(s.app, `/v1/admin/accounts/${accountId}/link`, { method: 'POST', cookie: admin.cookie, body: { platformAccountId: '777', accNum: 1, server: 'DEMO', ...body } });
  return { u, id: accountId!, before, link };
}
const sync = () => syncTradeLocker(s.ctx);

describe('TradeLocker, contre un faux serveur', () => {
  it('se connecte, renouvelle son jeton et repart du mot de passe si besoin', async () => {
    const c = client();
    expect(await c.listAccounts()).toEqual([{ id: '777', accNum: 1, name: 'Demo', currency: 'USD' }]);
    const logins = state.logins;
    state.valid.clear();
    await c.listAccounts();
    expect([state.logins - logins, state.refreshes > 0]).toEqual([0, true]);
    state.valid.clear();
    state.refuseRefresh = true;
    await c.listAccounts();
    expect(state.logins - logins).toBe(1);
    await expect(client('faux').listAccounts()).rejects.toThrow('401');
  });

  it('réessaie après une panne courte, puis abandonne après trois essais', async () => {
    const c = client();
    state.down = 2;
    expect(await c.listAccounts()).toHaveLength(1);
    state.down = 3;
    await expect(c.listAccounts()).rejects.toThrow('503');
    state.down = 0;
  });

  it('attend un compte de plateforme, vérifie le solde, puis ouvre', async () => {
    const { before, link, u, id } = await linked();
    expect(before.account).toMatchObject({ status: 'pending', statusReason: 'attente_plateforme', tradingConnected: false });
    state.balance = state.equity = 9_000;
    expect((await link()).json.error.code).toBe('solde_different');
    state.balance = state.equity = 10_000;
    expect((await link({ accNum: 2 })).status).toBe(502);
    expect((await link()).json.status).toBe('active');
    expect((await account(s, u.cookie, id)).account).toMatchObject({ status: 'active', tradingConnected: true, platformLogin: '777' });
    // Les ordres se passent sur la plateforme, jamais dans notre simulateur.
    expect((await call(s.app, `/v1/accounts/${id}/positions`, { cookie: u.cookie, body: { symbol: 'EURUSD', side: 'buy', lots: 1 } })).json.error.code).toBe('autre_plateforme');
  });

  it('enregistre solde, valeur, positions et ordres, même une position ouverte et fermée entre deux lectures', async () => {
    const { link, u, id } = await linked();
    await link();
    const now = Date.now();
    state.positions = [position('p1', now)];
    state.equity = 10_120;
    await sync();
    let v = await account(s, u.cookie, id);
    expect(v.metrics).toMatchObject({ balance: 10_000, equity: 10_120, tradedDays: 1 });
    expect(v.positions).toMatchObject([{ symbol: 'EURUSD', side: 'buy', lots: 1, openPrice: 1.1 }]);
    state.positions = [];
    state.balance = state.equity = 10_150;
    state.history = [filled('o1', 'p1', 'buy', 1.1, now), filled('o2', 'p1', 'sell', 1.1012, now + 1000), filled('o3', 'p2', 'sell', 1.101, now + 2000), filled('o4', 'p2', 'buy', 1.1007, now + 3000)];
    await sync();
    await sync();
    v = await account(s, u.cookie, id);
    expect(v.metrics).toMatchObject({ balance: 10_150, tradedDays: 1 });
    const rows = await db.select().from(positions).where(eq(positions.accountId, id)).orderBy(positions.openedAt);
    expect(rows.map((r) => [r.externalId, r.closePrice, r.closedAt !== null])).toEqual([['p1', 1.1012, true], ['p2', 1.1007, true]]);
    expect(await db.select().from(tradingOrders).where(eq(tradingOrders.accountId, id))).toHaveLength(4);
  });

  it('détecte une violation, puis ferme les positions sur la plateforme jusqu’à confirmation', async () => {
    const { link, u, id } = await linked();
    await link();
    state.positions = [position('p9')];
    state.equity = 9_499.99;
    await sync();
    expect((await account(s, u.cookie, id)).account).toMatchObject({ status: 'failed', statusReason: 'perte_jour' });
    await sync();
    expect(state.closed).toBe(1);
    await sync();
    const [a] = await db.select().from(simulatedAccounts).where(eq(simulatedAccounts.id, id));
    expect(a!.platformMeta).toMatchObject({ stopped: true });
    const calls = state.closed;
    await sync();
    expect(state.closed).toBe(calls);
  });

  it('garde le dernier état pendant une coupure, puis reprend seul', async () => {
    const { link, u, id } = await linked();
    await link();
    state.down = 1000;
    expect(await sync()).toEqual({ ok: 0, failed: 1 });
    expect((await account(s, u.cookie, id)).account).toMatchObject({ status: 'active', syncProblem: true, simulatedBalance: 10_000 });
    state.down = 0;
    state.balance = state.equity = 10_050;
    expect(await sync()).toEqual({ ok: 1, failed: 0 });
    expect((await account(s, u.cookie, id)).account).toMatchObject({ syncProblem: false, simulatedBalance: 10_050 });
    const kinds = (await db.select().from(accountEvents).where(eq(accountEvents.accountId, id))).map((e) => e.kind);
    expect(kinds).toEqual(expect.arrayContaining(['synchronisation_perdue', 'synchronisation_reprise', 'solde']));
  });

  it('fait réussir une phase après quatre jours tradés et prépare la suivante', async () => {
    const { link, u, id } = await linked();
    await link();
    for (let d = 0; d < 4; d++) {
      state.positions = [position(`j${d}`, s.ctx.now())];
      await sync();
      state.positions = [];
      state.balance = state.equity = 10_000 + (d + 1) * 260;
      await sync();
      if (d < 3) s.clock.offset += DAY;
    }
    expect((await account(s, u.cookie, id)).account.status).toBe('passed');
    const [next] = await db.select().from(simulatedAccounts).where(and(eq(simulatedAccounts.userId, u.id), eq(simulatedAccounts.phase, 2)));
    expect(next).toMatchObject({ status: 'pending', statusReason: 'attente_plateforme', parentId: id });
    s.clock.offset = 0;
  });
});
