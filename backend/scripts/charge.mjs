// Test de charge. L'API visée doit avoir TRUST_PROXY=1 : chaque client simulé reçoit alors sa propre adresse IP,
// et les limites de requêtes restent actives. À lancer sur une base de test, jamais en production.
//   DATABASE_URL=... node scripts/charge.mjs http://127.0.0.1:3200 [connexions] [secondes]
import autocannon from 'autocannon';
import pg from 'pg';

const [base, connections = 100, duration = 8] = [process.argv[2], ...process.argv.slice(3).map(Number)];
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const ip = () => Array.from({ length: 4 }, () => 1 + Math.floor(Math.random() * 250)).join('.');
const call = async (path, body, cookie) => {
  const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', origin: base, 'x-forwarded-for': ip(), ...(cookie && { cookie }) }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${path} ${r.status} ${await r.text()}`);
  return r;
};

// 40 traders avec un essai ouvert.
const stamp = Date.now();
const start = performance.now();
const traders = await Promise.all(
  Array.from({ length: 40 }, async (_, i) => {
    const r = await call('/v1/auth/register', { email: `charge-${stamp}-${i}@exemple.fr`, password: 'phrase-de-test-9f2k', displayName: 'Charge', ageConfirmed: true });
    const cookie = r.headers.get('set-cookie').split(';')[0];
    await db.query('update users set email_verified_at = now() where email = $1', [`charge-${stamp}-${i}@exemple.fr`]);
    const trial = await (await call('/v1/accounts', { formula: 'deux', size: 25000 }, cookie)).json();
    return { cookie, id: trial.account.id };
  }),
);
console.log(`40 inscriptions et 40 essais en même temps : ${Math.round(performance.now() - start)} ms au total`);

let failed = false;
async function load(title, request) {
  const r = await autocannon({ url: base, connections, duration, timeout: 10, requests: [
      {
        setupRequest: (q) => {
          const r = request();
          return { ...q, ...r, headers: { ...r.headers, 'x-forwarded-for': ip() } };
        },
      },
    ] });
  const bad = r.non2xx + r.errors + r.timeouts;
  failed ||= bad > 0;
  console.log(`${title} : ${Math.round(r.requests.average)} requêtes/s, médiane ${r.latency.p50} ms, 99 % sous ${r.latency.p99} ms, ${bad} erreur(s) sur ${r.requests.total}`);
}
const any = () => traders[Math.floor(Math.random() * traders.length)];
await load('Page d’accueil', () => ({ method: 'GET', path: '/' }));
await load('Catalogue', () => ({ method: 'GET', path: '/v1/catalog' }));
await load('Compte avec positions, connecté', () => {
  const t = any();
  return { method: 'GET', path: `/v1/accounts/${t.id}`, headers: { cookie: t.cookie } };
});
// Ordres : chaque trader ouvre 10 petites positions, tous en même temps. Le compte est verrouillé à chaque ordre.
const orders = performance.now();
const times = (
  await Promise.all(
    traders.map(async (t) => {
      const spent = [];
      for (let i = 0; i < 10; i++) {
        const s = performance.now();
        await call(`/v1/accounts/${t.id}/positions`, { symbol: 'EURUSD', side: i % 2 ? 'buy' : 'sell', lots: 0.01 }, t.cookie);
        spent.push(performance.now() - s);
      }
      return spent;
    }),
  )
).flat().sort((a, b) => a - b);
console.log(`400 ordres de 40 traders : ${Math.round(400_000 / (performance.now() - orders))} ordres/s, médiane ${Math.round(times[200])} ms, 99 % sous ${Math.round(times[395])} ms`);
await db.end();
process.exit(failed ? 1 : 0);
