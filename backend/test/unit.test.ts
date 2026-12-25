import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { render } from '../src/mail/templates.js';
import { decrypt, encrypt } from '../src/security/crypto.js';
import { checkTotp, totpCode, totpStep } from '../src/security/totp.js';
import { toCsv } from '../src/services/lists.js';
import { withdrawalEnd } from '../src/services/orders.js';
import { instrument, instruments, SimulatedMarket } from '../src/trading/market.js';
import { Ledger, type Rules } from '../src/trading/rules.js';
import { nextMidnight, parisDay } from '../src/trading/time.js';

const require = createRequire(import.meta.url);
const ENGINE = require('../../site/engine.js');
const CFG = require('../../site/config.js');
const config = (APP_SECRETS: string) => loadConfig({ NODE_ENV: 'test', DATABASE_URL: 'postgres://x/y', CORS_ORIGINS: 'http://localhost', SIMULATOR_SEED: 'graine-de-test-graine', APP_SECRETS });

const ledger = (key: string, size: number, phase = 0) => {
  const f = CFG.formulas[key];
  const cents = size * 100;
  const rules: Rules = { sizeCents: cents, dailyLossBps: f.daily * 10_000, maxLossBps: f.max * 10_000, trail: f.trail === 'day' ? 'end_of_day' : f.trail === 'live' ? 'live' : 'none', targetCents: f.targets.length ? Math.round(cents * f.targets[phase]) : null, minTradingDays: f.minDays, bestDayBps: f.cons ? f.cons * 10_000 : null };
  return new Ledger(rules, cents, cents, cents, [{ day: '2026-01-01', startCents: cents, pnlCents: 0, opened: 0 }]);
};

describe('règles', () => {
  it('donnent les mêmes résultats que le moteur du site, sur 600 parcours au hasard', () => {
    let x = 12345;
    const random = () => ((x = (Math.imul(x, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff);
    const seen = new Set<string>();
    for (let run = 0; run < 600; run++) {
      const key = ['deux', 'une', 'direct'][run % 3]!;
      const F = CFG.formulas[key];
      const t = ENGINE.create(key, 10_000);
      const l = ledger(key, 10_000);
      let failed: string | null = null;
      let passed = false;
      for (let day = 1; day <= 12 && !failed && !passed; day++) {
        for (let n = 0; n < 2 && !failed && !passed; n++) {
          const cents = Math.round((random() - 0.42) * 90_000);
          // Site : on applique directement le gain, comme dans tests/regles.test.js.
          t.bal = Math.round(t.bal * 100 + cents) / 100;
          t.dpl[t.day] = (t.dpl[t.day] || 0) + cents / 100;
          if (!t.days.includes(t.day)) t.days.push(t.day);
          if (F.trail === 'live') t.peak = Math.max(t.peak, t.bal);
          const site = ENGINE.check(t, {}, CFG.markets, F);
          l.today.opened++;
          l.setBalance(l.balance + cents);
          failed = l.breach(l.balance);
          passed = !failed && l.passed(0);
          expect([site === 'perdu', site === 'phase' || site === 'reussi'], `${key} parcours ${run} jour ${day}`).toEqual([failed !== null, passed]);
          if (failed) expect(t.reason).toBe(failed === 'perte_totale' ? 'perte maximale totale' : 'perte maximale du jour');
          else if (!passed) expect(ENGINE.floors(t, F).near * 100).toBeCloseTo(l.floors().nearest, 4);
          seen.add(`${key}:${failed ?? passed}`);
        }
        if (!failed && !passed) {
          passed = ENGINE.nextDay(t, {}, CFG.markets, F) === 'reussi';
          l.startDay(`2026-01-${String(day + 1).padStart(2, '0')}`);
        }
      }
    }
    // Le hasard a bien traversé les réussites et les deux sortes d'échec.
    for (const k of ['deux:true', 'une:true', 'deux:perte_jour', 'direct:perte_totale']) expect(seen).toContain(k);
  });

  it('calculent la perte du jour sur la valeur du compte, au centime près', () => {
    const l = ledger('deux', 10_000);
    expect(l.breach(950_000)).toBeNull();
    expect(l.breach(949_999)).toBe('perte_jour');
    expect(l.lowest).toBe(949_999);
  });

  it('ne font jamais dépasser la taille de départ à la limite suiveuse', () => {
    const l = ledger('direct', 10_000);
    l.setBalance(1_500_000);
    expect(l.floors().total).toBe(1_000_000);
  });
});

describe('temps', () => {
  it('trouve minuit à Paris, même les jours de changement d’heure', () => {
    const at = (iso: string) => new Date(nextMidnight(Date.parse(iso))).toISOString();
    expect(at('2026-12-25T12:00:00Z')).toBe('2026-12-25T23:00:00.000Z');
    expect(at('2026-03-28T23:30:00Z')).toBe('2026-03-29T22:00:00.000Z');
    expect(at('2026-10-24T22:30:00Z')).toBe('2026-10-25T23:00:00.000Z');
    expect(at('2039-06-01T10:00:00Z')).toBe('2039-06-01T22:00:00.000Z');
    expect(parisDay(Date.parse('2026-12-31T23:30:00Z'))).toBe('2027-01-01');
  });
  it('reporte la fin des 14 jours après un week-end ou un jour férié', () => {
    const end = (iso: string) => new Date(withdrawalEnd(new Date(iso))).toISOString();
    expect(end('2026-06-01T10:00:00Z')).toBe('2026-06-15T22:00:00.000Z');
    // 14e jour le samedi 20 juin : jusqu'au lundi soir.
    expect(end('2026-06-06T10:00:00Z')).toBe('2026-06-22T22:00:00.000Z');
    // 14e jour le vendredi 25 décembre : jusqu'au lundi 28.
    expect(end('2026-12-11T10:00:00Z')).toBe('2026-12-28T23:00:00.000Z');
    // Lundi de Pâques, 6 avril 2026 : jusqu'au mardi.
    expect(end('2026-03-23T10:00:00Z')).toBe('2026-04-07T22:00:00.000Z');
  });
});

describe('marché fictif', () => {
  it('donne le même prix à l’API et au worker, et un autre avec une autre graine', () => {
    const [a, b, c] = [new SimulatedMarket('une graine'), new SimulatedMarket('une graine'), new SimulatedMarket('autre graine')];
    const i = instrument('EURUSD')!;
    const t = Date.parse('2026-12-25T10:00:00Z');
    expect(a.quote(i, t)).toEqual(b.quote(i, t));
    expect(a.quote(i, t)).not.toEqual(c.quote(i, t));
  });
  it('reste réaliste : écart positif, mouvement borné, bougies cohérentes', () => {
    const m = new SimulatedMarket('une graine');
    for (const i of instruments) {
      for (let h = 0; h < 400; h++) {
        const q = m.quote(i, Date.parse('2026-01-01T00:00:00Z') + h * 3_600_000);
        expect(q.ask).toBeGreaterThan(q.bid);
        expect(Math.abs(q.bid / i.base - 1)).toBeLessThan(0.07);
      }
      for (const [, open, high, low, close] of m.candles(i, 60, 30, Date.parse('2026-01-05T10:00:30Z'))) expect(high >= Math.max(open, close) && low <= Math.min(open, close)).toBe(true);
    }
  });
});

describe('sécurité', () => {
  it('suit le code à usage unique officiel (RFC 6238) et refuse de le rejouer', () => {
    const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
    expect(totpCode(secret, totpStep(59_000))).toBe('287082');
    expect(totpCode(secret, totpStep(1_111_111_109_000))).toBe('081804');
    const step = checkTotp(secret, '287082', null, 59_000);
    expect(step).toBe(1);
    expect(checkTotp(secret, '287082', step, 59_000)).toBeNull();
    expect(checkTotp(secret, '287082', null, 300_000)).toBeNull();
  });
  it('déchiffre avec l’ancienne clé après une rotation, jamais avec une autre', () => {
    const [old, next, other] = ['a'.repeat(32), 'b'.repeat(32), 'c'.repeat(32)];
    const box = encrypt(config(old), 'totp', 'secret');
    expect(box).not.toContain('secret');
    expect(decrypt(config(`${next},${old}`), 'totp', box)).toBe('secret');
    expect(() => decrypt(config(other), 'totp', box)).toThrow();
    expect(() => decrypt(config(old), 'autre-usage', box)).toThrow();
  });
  it('neutralise les formules dans un export CSV', () => {
    expect(toCsv([{ a: '=HYPERLINK("x")', b: -12.5, c: 'x,"y"', d: null }])).toBe('a,b,c,d\r\n"\'=HYPERLINK(""x"")",-12.5,"x,""y""",');
  });
  it('échappe les textes du client dans les e-mails', () => {
    const m = render('support_reply', { subject: '<img src=x onerror=alert(1)>', id: 'x' }, 'https://exemple.fr');
    expect(m.html).not.toContain('<img src=x');
    expect(m.subject).not.toContain('\n');
  });
});
