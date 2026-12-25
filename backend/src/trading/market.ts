// Marché fictif du simulateur interne. Ce ne sont pas de vrais cours.
// Le prix dépend seulement de la graine et de l'heure : l'API et le worker lisent donc le même prix,
// et un contrôle en retard peut rejouer chaque seconde passée.

export interface Instrument {
  symbol: string;
  name: string;
  base: number;
  decimals: number;
  spread: number;
  /** Valeur en dollars d'un mouvement de 1 pour 1 lot. */
  multiplier: number;
  leverage: number;
  /** Agitation du prix par rapport à EUR/USD. */
  scale: number;
}
export const instruments: Instrument[] = [
  { symbol: 'EURUSD', name: 'EUR/USD', base: 1.08, decimals: 5, spread: 0.00008, multiplier: 100_000, leverage: 30, scale: 1 },
  { symbol: 'XAUUSD', name: 'Or', base: 3000, decimals: 2, spread: 0.3, multiplier: 100, leverage: 20, scale: 1.8 },
  { symbol: 'INDEX', name: 'Indice actions', base: 20_000, decimals: 1, spread: 1.5, multiplier: 20, leverage: 20, scale: 2 },
  { symbol: 'BTCUSD', name: 'Bitcoin', base: 90_000, decimals: 0, spread: 25, multiplier: 1, leverage: 2, scale: 4.5 },
];
export const instrument = (symbol: string) => instruments.find((i) => i.symbol === symbol);

// Période en secondes et amplitude relative de chaque vague.
const waves: Array<[period: number, amplitude: number]> = [[3, 0.000015], [17, 0.00005], [97, 0.00012], [701, 0.0004], [5003, 0.0012], [40_009, 0.0032], [300_007, 0.009]];

function hash(seed: number, wave: number, cell: number): number {
  let h = seed ^ Math.imul(wave + 1, 0x9e3779b1) ^ Math.imul(cell, 0x85ebca6b) ^ Math.imul(Math.floor(cell / 4294967296), 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  h ^= h >>> 16;
  return (h >>> 0) / 2147483648 - 1;
}
function seedOf(text: string): number {
  let h = 2166136261;
  for (const c of text) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}

export interface Quote {
  bid: number;
  ask: number;
}

export class SimulatedMarket {
  private readonly seeds: Map<string, number>;
  constructor(seed: string) {
    this.seeds = new Map(instruments.map((i) => [i.symbol, seedOf(`${seed}:${i.symbol}`)]));
  }
  quote(i: Instrument, ms: number): Quote {
    const t = ms / 1000;
    const seed = this.seeds.get(i.symbol)!;
    let move = 0;
    waves.forEach(([period, amplitude], w) => {
      const x = t / period;
      const cell = Math.floor(x);
      const f = x - cell;
      const a = hash(seed, w, cell);
      move += amplitude * (a + (hash(seed, w, cell + 1) - a) * f * f * (3 - 2 * f));
    });
    const bid = Number((i.base * (1 + move * i.scale)).toFixed(i.decimals));
    return { bid, ask: Number((bid + i.spread).toFixed(i.decimals)) };
  }
  /** Bougies [heure, ouverture, haut, bas, clôture], de la plus ancienne à la plus récente. */
  candles(i: Instrument, stepSeconds: number, count: number, now: number) {
    const step = stepSeconds * 1000;
    const last = Math.floor(now / step) * step;
    return Array.from({ length: count }, (_, k) => {
      const start = last - (count - 1 - k) * step;
      const points: number[] = [];
      for (let j = 0; j <= 12; j++) {
        const at = start + (step * j) / 12;
        if (j && at > now) break;
        points.push(this.quote(i, at).bid);
      }
      return [start, points[0]!, Math.max(...points), Math.min(...points), points.at(-1)!] as const;
    });
  }
}

export const pnlCents = (i: Instrument, side: string, lots: number, open: number, q: Quote) => Math.round((side === 'buy' ? q.bid - open : open - q.ask) * lots * i.multiplier * 100);
export const marginCents = (i: Instrument, lots: number, price: number) => Math.round((price * lots * i.multiplier * 100) / i.leverage);
