// Outils partagés par l'espace client et l'administration : appels à l'API, affichage sûr, formats français.

export const API = window.TC_ENV?.api ?? null;
export const $ = (id) => document.getElementById(id);
export const all = (selector, root = document) => [...root.querySelectorAll(selector)];

/* ---------- Affichage. Toute valeur est échappée, sauf un morceau déjà construit par html ---------- */
class Safe {
  constructor(text) {
    this.text = text;
  }
}
const show = (v) => (v instanceof Safe ? v.text : Array.isArray(v) ? v.map(show).join('') : v === null || v === undefined || v === false ? '' : String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`));
export const html = (parts, ...values) => new Safe(parts.reduce((s, p, i) => s + show(values[i - 1]) + p));
export const put = (el, content) => void (el.innerHTML = show(content));

/* ---------- Formats ---------- */
export const num = (v, d = 0) => Number(v).toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d }).replace(/\s/g, '\u00a0');
const money = (sign) => (v, d = v % 1 ? 2 : 0) => `${num(v, d)}\u00a0${sign}`;
export const usd = money('$');
export const eur = (cents) => money('€')(cents / 100);
export const signed = (v) => (v < 0 ? '−' : v > 0 ? '+' : '') + usd(Math.abs(v));
export const pc = (bps) => `${num(bps / 100, bps % 100 ? 1 : 0)}\u00a0%`;
const at = (options) => (v) => (v ? new Date(v).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', ...options }) : '—');
export const date = at({ day: 'numeric', month: 'long', year: 'numeric' });
export const time = at({ day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/* ---------- Mots affichés à la place des codes du serveur ---------- */
export const words = {
  account: { active: 'Actif', passed: 'Réussi', failed: 'Perdu', closed: 'Terminé', pending: 'En attente' },
  reason: { perte_totale: 'Perte maximale totale dépassée', perte_jour: 'Perte maximale du jour dépassée', attente_identite: 'Identité à vérifier', attente_validation: 'Contrôle du parcours par notre équipe', delai_retractation: 'Ouverture après les 14 jours de rétractation', attente_plateforme: 'Création sur la plateforme de trading', duree_terminee: 'Durée terminée', inactivite: 'Aucune position pendant la durée prévue', plafond_atteint: 'Total maximal versé', rembourse: 'Commande remboursée', remplace: 'Remplacé par un nouvel essai', suppression: 'Compte client supprimé', admin: 'Fermé par notre équipe' },
  order: { draft: 'À compléter', awaiting_payment: 'Paiement en attente', paid: 'Payée', cancelled: 'Annulée', expired: 'Expirée', refunded: 'Remboursée' },
  payout: { requested: 'Contrôle en cours', approved: 'Accepté, paiement en préparation', rejected: 'Refusé', paid: 'Payé' },
  refund: { requested: 'Demandé', processing: 'En cours', succeeded: 'Effectué', failed: 'À relancer', rejected: 'Refusé' },
  ticket: { open: 'En attente de réponse', answered: 'Réponse reçue', closed: 'Fermée' },
  identity: { none: 'Pas encore demandée', pending: 'Contrôle en cours', verified: 'Vérifiée', rejected: 'À revoir avec le support' },
  close: { client: 'Fermée par vous', stop: 'Stop', objectif: 'Objectif', violation: 'Limite dépassée', plateforme: 'Fermée sur la plateforme', admin: 'Fermée par l’équipe', remplace: 'Essai remplacé', duree_terminee: 'Durée terminée', fin_concours: 'Fin du concours', rembourse: 'Remboursement', inactivite: 'Inactivité' },
  event: { cree: 'Compte créé', en_attente: 'En attente', ouvert: 'Compte ouvert', premiere_position: 'Première position', violation: 'Limite dépassée', ferme: 'Compte fermé', reussi: 'Étape réussie', solde: 'Solde modifié', versement_demande: 'Versement demandé', versement_paye: 'Versement payé', inactivite_prevenue: 'Avertissement d’inactivité', synchronisation_perdue: 'Plateforme injoignable', synchronisation_reprise: 'Plateforme de nouveau lue', positions_fermees_plateforme: 'Positions fermées sur la plateforme' },
};
words.method = { carte: 'Carte bancaire', paypal: 'PayPal', crypto: 'Crypto' };
words.payoutKind = { 'usdt-tron': 'USDT, réseau Tron', 'usdc-polygon': 'USDC, réseau Polygon', 'usdc-ethereum': 'USDC, réseau Ethereum', virement: 'Virement bancaire (IBAN)' };
export const word = (kind, code) => words[kind]?.[code] ?? code ?? '';

/* ---------- API ---------- */
export class ApiError extends Error {
  constructor(status, body) {
    super(body?.error?.message ?? 'Le serveur ne répond pas. Réessayez dans un instant.');
    this.status = status;
    this.code = body?.error?.code;
    this.details = body?.error?.details ?? [];
  }
}
export async function api(method, path, body) {
  let res;
  try {
    res = await fetch(API + path, { method, credentials: 'include', ...(body && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
  } catch {
    throw new ApiError(0);
  }
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}
export const get = (path) => api('GET', path);
export const post = (path, body) => api('POST', path, body);

/* ---------- Formulaires : un seul gestionnaire, message d'erreur à côté du bouton ---------- */
const readForm = (form) => Object.fromEntries([...new FormData(form)].map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v]));
export function onSubmit(form, action) {
  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const out = form.querySelector('.msg');
    const button = e.submitter ?? form.querySelector('button');
    if (button.disabled) return;
    button.disabled = true;
    say(out, '');
    all('[aria-invalid]', form).forEach((x) => x.removeAttribute('aria-invalid'));
    try {
      const done = await action(readForm(form), button.value, form);
      if (done) say(out, done);
    } catch (err) {
      fail(out, err, form);
    } finally {
      button.disabled = false;
    }
  });
}
export function say(out, text, bad = false) {
  if (!out) return;
  out.textContent = text;
  out.classList.toggle('neg', bad);
}
export function fail(out, err, form) {
  if (!(err instanceof ApiError)) console.error(err);
  const known = err instanceof ApiError;
  const [first] = known ? err.details : [];
  say(out, !known ? 'Une erreur est survenue. Rechargez la page.' : first ? first.message : err.message, true);
  for (const d of known ? err.details : []) form?.elements[d.champ.split('.').at(-1)]?.setAttribute?.('aria-invalid', 'true');
}
/** Un bouton qui fait une action. Le texte d'erreur va dans l'élément .msg le plus proche. */
export async function act(button, action) {
  if (button.disabled) return;
  button.disabled = true;
  try {
    await action();
  } catch (err) {
    fail(button.closest('.panel, form, section')?.querySelector('.msg') ?? $('flash'), err);
  } finally {
    button.disabled = false;
  }
}

/* ---------- Petits morceaux de page ---------- */
export const field = (label, name, attrs = html``, hint = '') => html`<label class="field">${label}<input name="${name}" ${attrs}>${hint && html`<span class="fine">${hint}</span>`}</label>`;
export const check = (name, text, required = true) => html`<label class="check"><input type="checkbox" name="${name}" ${required ? html`required` : ''}><span>${text}</span></label>`;
export const kpi = (list) => html`<div class="kpi">${list.map(([label, value, bad]) => html`<div><div class="soft small">${label}</div><div class="big${bad ? ' neg' : ''}">${value}</div></div>`)}</div>`;
export const meter = (label, value, max, text, bad = false) => html`<div class="meter${bad ? ' bad' : ''}"><div class="head"><span>${label}</span><b>${text}</b></div><i><b style="width:${Math.max(0, Math.min(100, max ? (value / max) * 100 : 0))}%"></b></i></div>`;
export const status = (kind, code) => html`<span class="st st-${code}">${word(kind, code)}</span>`;
export const empty = (text) => html`<p class="soft">${text}</p>`;
/** Tableau qui devient une liste sur téléphone. columns : [titre, cellule, droite] */
export const table = (columns, rows, none) => (rows.length ? html`<table class="wide"><thead><tr>${columns.map((c) => html`<th>${c[0]}</th>`)}</tr></thead><tbody>${rows.map((r) => html`<tr>${columns.map((c) => html`<td data-l="${c[0]}">${c[1](r)}</td>`)}</tr>`)}</tbody></table>` : empty(none));

const chart = { grid: 'var(--line)', up: 'var(--up)', down: 'var(--bad)' };
/** Bougies [heure, ouverture, haut, bas, clôture], avec des lignes [prix, texte]. */
export function candles(el, list, decimals, lines = []) {
  const [w, h] = [el.clientWidth, el.clientHeight];
  if (!w || !list.length) return;
  const n = Math.min(list.length, Math.floor((w - 76) / 8));
  const b = list.slice(-n);
  const [low, high] = [Math.min(...b.map((x) => x[3])), Math.max(...b.map((x) => x[2]))];
  const pad = (high - low) * 0.08 || 1;
  const [lo, hi] = [low - pad, high + pad];
  const y = (v) => 8 + ((hi - v) / (hi - lo)) * (h - 16);
  const s = (w - 76) / n;
  el.setAttribute('viewBox', `0 0 ${w} ${h}`);
  put(el, [
    [0, 1, 2, 3].map((i) => lo + ((hi - lo) * (i + 0.5)) / 4).map((v) => html`<line x1="0" x2="${w - 72}" y1="${y(v)}" y2="${y(v)}" stroke="${chart.grid}" opacity=".6"/><text x="${w}" y="${y(v) + 4}" text-anchor="end">${num(v, decimals)}</text>`),
    b.map(([, open, top, bottom, close], i) => {
      const x = i * s + s / 2;
      const color = close >= open ? chart.up : chart.down;
      return html`<line x1="${x}" x2="${x}" y1="${y(top)}" y2="${y(bottom)}" stroke="${color}"/><rect x="${x - s * 0.34}" width="${s * 0.68}" y="${y(Math.max(open, close))}" height="${Math.max(1.5, Math.abs(y(open) - y(close)))}" fill="${color}"/>`;
    }),
    lines.filter(([v]) => v > lo && v < hi).map(([v, text]) => html`<line x1="0" x2="${w - 72}" y1="${y(v)}" y2="${y(v)}" stroke="var(--ink)" stroke-dasharray="6 5"/><text x="4" y="${y(v) - 6}" style="fill:var(--ink)">${text}</text>`),
  ]);
}
/** Courbe du solde, avec l'objectif et la limite de perte. */
export function curve(el, values, { target, floor, size }) {
  const [w, h] = [el.clientWidth, 260];
  if (!w) return;
  const a = values.length > 1 ? values : [size, ...values, ...(values.length ? [] : [size])];
  const lo = Math.min(floor, ...a) - size * 0.01;
  const hi = Math.max(target ?? 0, size * 1.03, ...a) + size * 0.01;
  const y = (v) => 8 + ((hi - v) / (hi - lo)) * (h - 16);
  const x = (i) => 6 + (i * (w - 16)) / (a.length - 1);
  const line = (v, text, color, above) => html`<line x1="0" x2="${w}" y1="${y(v)}" y2="${y(v)}" stroke="${color}" stroke-width="2" stroke-dasharray="6 5"/><text x="4" y="${y(v) + (above ? -7 : 17)}">${text} ${usd(v)}</text>`;
  el.setAttribute('viewBox', `0 0 ${w} ${h}`);
  put(el, html`${target ? line(target, 'Objectif', 'var(--acc)') : ''}${line(floor, 'Perte maximale', 'var(--bad)', true)}<polyline points="${a.map((v, i) => `${x(i)},${y(v)}`).join(' ')}" fill="none" stroke="var(--acc)" stroke-width="3" stroke-linejoin="round"/>`);
}

const names = new Intl.DisplayNames(['fr'], { type: 'region' });
const codes = 'AF AL DZ AD AO AR AM AU AT AZ BS BH BD BB BY BE BZ BJ BT BO BA BW BR BN BG BF BI KH CM CA CV CF TD CL CN CO KM CG CD CR CI HR CY CZ DK DJ DM DO EC EG SV GQ ER EE SZ ET FJ FI FR GA GM GE DE GH GR GD GT GN GW GY HT HN HK HU IS IN ID IQ IE IL IT JM JP JO KZ KE KW KG LA LV LB LS LR LI LT LU MO MG MW MY MV ML MT MR MU MX MD MC MN ME MA MZ NA NP NL NZ NI NE NG MK NO OM PK PA PG PY PE PH PL PT QA RO RW SM SA SN RS SC SL SG SK SI SO ZA KR ES LK SR SE CH TW TZ TH TG TT TN TR TM UG UA AE GB US UY UZ VE VN YE ZM ZW'.split(' ');
export const countries = codes.map((c) => [c, names.of(c)]).sort((a, b) => a[1].localeCompare(b[1], 'fr'));
export const countrySelect = (value) => html`<label class="field">Pays<select name="country" required autocomplete="country"><option value="">Choisir</option>${countries.map(([c, n]) => html`<option value="${c}" ${c === value ? html`selected` : ''}>${n}</option>`)}</select></label>`;
