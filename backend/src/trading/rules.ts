// Règles des comptes simulés. Fonctions pures : mêmes calculs pour le simulateur et pour une plateforme externe.
// Montants en centimes. Les résultats doivent rester identiques à ceux de site/engine.js, contrôlés par test/rules.test.ts.

export interface Rules {
  sizeCents: number;
  dailyLossBps: number;
  maxLossBps: number;
  trail: 'none' | 'end_of_day' | 'live';
  targetCents: number | null;
  minTradingDays: number;
  bestDayBps: number | null;
}
export interface Day {
  day: string;
  startCents: number;
  pnlCents: number;
  opened: number;
}
export type Breach = 'perte_totale' | 'perte_jour';

const part = (cents: number, bps: number) => Math.round((cents * bps) / 10_000);

export class Ledger {
  constructor(
    readonly rules: Rules,
    public balance: number,
    public dayStart: number,
    public peak: number,
    public days: Day[],
    public lowest = balance,
  ) {}

  get today(): Day {
    return this.days.at(-1)!;
  }

  /** Limites de valeur du compte. Une limite suiveuse ne dépasse jamais la taille de départ. */
  floors() {
    const { sizeCents: size, dailyLossBps, maxLossBps, trail } = this.rules;
    const daily = this.dayStart - part(size, dailyLossBps);
    const total = trail === 'none' ? size - part(size, maxLossBps) : Math.min(size, this.peak - part(size, maxLossBps));
    return { daily, total, nearest: Math.max(daily, total) };
  }

  /** À minuit, le solde devient le point de départ de la perte du jour. */
  startDay(day: string) {
    if (this.today.day === day) return;
    if (this.rules.trail === 'end_of_day') this.peak = Math.max(this.peak, this.balance);
    this.dayStart = this.balance;
    this.days.push({ day, startCents: this.balance, pnlCents: 0, opened: 0 });
  }

  setBalance(balance: number) {
    this.balance = balance;
    this.today.pnlCents = balance - this.today.startCents;
    if (this.rules.trail === 'live') this.peak = Math.max(this.peak, balance);
  }

  breach(equity: number): Breach | null {
    this.lowest = Math.min(this.lowest, equity);
    const f = this.floors();
    if (equity >= f.nearest) return null;
    return f.total >= f.daily ? 'perte_totale' : 'perte_jour';
  }

  get tradedDays() {
    return this.days.filter((d) => d.opened > 0).length;
  }
  get bestDay() {
    return Math.max(0, ...this.days.map((d) => d.pnlCents));
  }
  /** Règle du meilleur jour : un seul jour ne fait pas l'essentiel du gain. */
  get consistent() {
    const gain = this.balance - this.rules.sizeCents;
    return this.rules.bestDayBps === null || (gain > 0 && this.bestDay * 10_000 <= this.rules.bestDayBps * gain + 5_000);
  }

  /** Vrai quand l'étape est réussie. Une position ouverte bloque : le gain n'est pas encore acquis. */
  passed(openPositions: number) {
    const { targetCents, sizeCents, minTradingDays } = this.rules;
    return targetCents !== null && openPositions === 0 && this.balance >= sizeCents + targetCents && this.tradedDays >= minTradingDays && this.consistent;
  }
}
