// Une journée de trading va de minuit à minuit, heure de Paris.
const format = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' });
export const parisDay = (ms: number) => format.format(ms);

/** Premier instant du jour de Paris suivant. Recherche par moitiés, donc juste aussi aux changements d'heure. */
export function nextMidnight(ms: number): number {
  const day = parisDay(ms);
  let lo = Math.floor(ms / 1000);
  let hi = lo + 26 * 3600;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (parisDay(mid * 1000) === day) lo = mid;
    else hi = mid;
  }
  return hi * 1000;
}
