import { $, API, act, all, api, ApiError, date, empty, eur, field, get, html, kpi, num, onSubmit, pc, post, put, signed, status, table, time, usd, word } from './commun.js';

const main = $('main');
let me = null;
let visit = 0;
const go = (hash) => void (location.hash = hash);

/* ---------- Listes : une page par liste du serveur ---------- */
const titles = { users: 'Clients', orders: 'Commandes', accounts: 'Comptes simulés', trades: 'Positions', 'trading-orders': 'Ordres de trading', violations: 'Violations', payouts: 'Versements', payments: 'Paiements de test', refunds: 'Remboursements', contests: 'Concours', 'contest-entries': 'Participants aux concours', vip: 'VIP', referrals: 'Parrainages', vouchers: 'Bons', tickets: 'Support', emails: 'E-mails', alerts: 'Alertes', 'agent-actions': 'Actions des agents', audit: 'Journal d’audit' };
const adminOnly = ['emails', 'alerts', 'agent-actions', 'audit'];
const heads = { at: 'Date', email: 'E-mail', status: 'État', name: 'Nom', role: 'Rôle', country: 'Pays', identity: 'Identité', vip: 'VIP', verified: 'E-mail vérifié', offer: 'Offre', kind: 'Type', amount_eur: 'Montant', discount: 'Réduction', platform: 'Plateforme', provider: 'Prestataire', method: 'Moyen', news: 'Nouveautés', paid_at: 'Payée le', reason: 'Raison', phase: 'Phase', formula: 'Formule', size_usd: 'Taille', balance_usd: 'Solde', equity_usd: 'Valeur', login: 'Numéro', sync_failures: 'Lectures ratées', symbol: 'Marché', side: 'Sens', lots: 'Lots', open_price: 'Entrée', close_price: 'Sortie', closed_at: 'Fermée le', close_reason: 'Raison', pnl_usd: 'Résultat', type: 'Type', price: 'Prix', rule: 'Règle', value_usd: 'Valeur', limit_usd: 'Limite', gain_usd: 'Gain', amount_usd: 'Montant', note: 'Note', reference: 'Référence', refunded_eur: 'Remboursé', ends_at: 'Fin', places: 'Places', taken: 'Inscrits', contest: 'Concours', alias: 'Pseudo', rank: 'Rang', invited: 'Invité', voucher: 'Bon donné', percent: 'Pourcentage', expires_at: 'Expire le', subject: 'Sujet', template: 'Modèle', attempts: 'Essais', error: 'Erreur', sent_at: 'Envoyé le', message: 'Message', agent: 'Agent', action: 'Action', summary: 'Résumé', cost_eur: 'Coût', target_type: 'Cible', ip: 'IP', details: 'Détail' };
const kindOf = { users: 'account', orders: 'order', accounts: 'account', payouts: 'payout', refunds: 'refund', tickets: 'ticket', 'contest-entries': 'account', referrals: 'order' };
const more = { status: { created: 'Page ouverte', succeeded: 'Payé', usable: 'Disponible', used: 'Utilisé', revoked: 'Annulé', sent: 'Envoyé', resolved: 'Réglée', planned: 'Prévu', ended: 'Terminé', awarded: 'Lots remis', elite: 'VIP Elite', vip: 'VIP', done: 'Fait', refused: 'Refusé', awaiting_approval: 'À valider', approved: 'Accepté', suspended: 'Suspendu', ok: 'Réussi', refus: 'Refusé', trial: 'Essai', challenge: 'Challenge', rewarded: 'Récompensé', contest: 'Concours', failed: 'Échec', expired: 'Expiré', pending: 'En attente', open: 'Ouvert', closed: 'Fermé', refunded: 'Remboursé' } };
const cell = (list, key, r) => {
  const v = r[key];
  if (v === null || v === undefined || v === '') return '—';
  if (key === 'status') return html`<span class="st st-${v}">${kindOf[list] && word(kindOf[list], v) !== v ? word(kindOf[list], v) : (more.status[v] ?? v)}</span>`;
  if (key === 'identity') return word('identity', v);
  if (key === 'reason' || key === 'rule') return word('reason', v);
  if (key === 'close_reason') return word('close', v);
  if (key === 'kind') return more.status[v] ?? { standard: 'Prix normal', welcome: 'Bienvenue' }[v] ?? v;
  if (key === 'side') return v === 'buy' ? 'Achat' : 'Vente';
  if (key === 'pnl_usd' || key === 'gain_usd') return html`<b class="${v < 0 ? 'neg' : ''}">${signed(v)}</b>`;
  if (key.endsWith('_usd')) return usd(v);
  if (key.endsWith('_eur')) return eur(v * 100);
  if (key === 'percent') return `${num(v)} %`;
  if (key === 'at' || key.endsWith('_at')) return time(v);
  if (typeof v === 'boolean') return v ? 'Oui' : 'Non';
  return v;
};
const isAdmin = () => me.role === 'admin';
/** Les actions possibles sur une ligne. Le serveur vérifie de nouveau chaque droit et chaque étape. */
const rowActions = {
  users: (r) => html`<a class="btn s o" href="#/client/${r.id}">Ouvrir</a>`,
  accounts: (r) => html`<a class="btn s o" href="#/compte/${r.id}">Ouvrir</a>`,
  violations: (r) => html`<a class="btn s o" href="#/compte/${r.account}">Ouvrir</a>`,
  tickets: (r) => html`<a class="btn s o" href="#/ticket/${r.id}">Ouvrir</a>`,
  payouts: (r) => isAdmin() && ['requested', 'approved'].includes(r.status) && html`<a class="btn s" href="#/versement/${r.id}">Traiter</a>`,
  refunds: (r) => isAdmin() && ['requested', 'processing'].includes(r.status) && html`<button class="btn s" type="button" data-do="refund:approve:${r.id}">${r.status === 'processing' ? 'Relancer' : 'Accepter'}</button> ${r.status === 'processing' && r.provider === 'nowpayments' && html`<a class="btn s o" href="#/rembourse/${r.id}">Noter comme fait</a>`}${r.status === 'requested' && html`<button class="btn s o" type="button" data-do="refund:reject:${r.id}">Refuser</button>`}`,
  orders: (r) => isAdmin() && r.status === 'paid' && r.amount_eur > 0 && html`<a class="btn s o" href="#/rembourser/${r.id}">Rembourser</a>`,
  contests: (r) => isAdmin() && r.status === 'ended' && html`<button class="btn s" type="button" data-do="award:x:${r.id}">Remettre les lots</button>`,
  alerts: (r) => r.status === 'open' && html`<button class="btn s o" type="button" data-do="alert:x:${r.id}">Marquer réglée</button>`,
  'agent-actions': (r) => r.status === 'awaiting_approval' && html`<button class="btn s" type="button" data-do="agent:yes:${r.id}">Accepter</button> <button class="btn s o" type="button" data-do="agent:no:${r.id}">Refuser</button>`,
};
const doIt = {
  refund: (action, id) => post(`/v1/admin/refunds/${id}/review`, { action }),
  award: (_, id) => post(`/v1/admin/contests/${id}/award`),
  alert: (_, id) => post(`/v1/admin/alerts/${id}/resolve`),
  agent: (yes, id) => post(`/v1/admin/agent-actions/${id}/review`, { approve: yes === 'yes' }),
};
const PAGE = 50;
const filters = () => new URLSearchParams(location.hash.split('?')[1] ?? '');

const pages = {
  '': {
    title: 'Vue d’ensemble',
    load: () => get('/v1/admin/stats'),
    view: ({ stats: s, salesOpen, paymentProvider, environment }) => {
      const todo = [['Versements à contrôler', s.payoutsToReview, 'liste/payouts?status=requested'], ['Remboursements à traiter', s.refundsToReview, 'liste/refunds'], ['Comptes récompensés à valider', s.accountsToValidate, 'liste/accounts?status=pending'], ['Comptes à relier à TradeLocker', s.accountsToLink, 'liste/accounts?status=pending'], ['Identités à contrôler', s.identitiesToReview, 'liste/accounts?status=pending'], ['Messages sans réponse', s.openTickets, 'liste/tickets?status=open'], ['Alertes ouvertes', s.openAlerts, 'liste/alerts?status=open']];
      const steps = [['Inscrits', s.users], ['E-mail vérifié', s.verified], ['Essai lancé', s.withTrial], ['Acheteurs', s.buyers]];
      const stage = (kind, phase) => s.accounts.filter((a) => a.kind === kind && a.phase === phase).reduce((o, a) => ({ ...o, [a.status]: a.n }), {});
      const rate = (x) => ((x.passed ?? 0) + (x.failed ?? 0) ? pc(Math.round(((x.passed ?? 0) / ((x.passed ?? 0) + (x.failed ?? 0))) * 100) * 100) : '—');
      return html`<h1>Vue d'ensemble</h1><p class="soft">Environnement : ${environment}. Ventes de test ${salesOpen ? 'ouvertes' : 'fermées'}, prestataire : ${paymentProvider}. Aucun argent réel ne circule.</p><div class="grid g2"><div class="panel"><h2>À faire</h2><dl>${todo.map(([label, n, link]) => html`<div><dt><a href="#/${link}">${label}</a></dt><dd>${num(n)}</dd></div>`)}</dl></div><div class="panel"><h2>Du premier pas à l'achat</h2><dl>${steps.map(([label, n], i) => html`<div><dt>${label}</dt><dd>${num(n)}${i && steps[0][1] ? html` <span class="soft">(${num((n / steps[0][1]) * 100)} %)</span>` : ''}</dd></div>`)}</dl></div></div><div class="panel"><h2>Argent, en test</h2>${kpi([['Ventes nettes', eur(s.testRevenueEur * 100)], ['Versements payés', usd(s.payoutsPaidUsd)], ['Part due aujourd’hui', usd(s.gainShareNowUsd)], ['Maximum possible', usd(s.maximumOwedUsd)]])}<p class="soft small">La part due est celle des comptes récompensés, si tous demandaient leur versement maintenant. Le maximum suppose que chacun atteint son plafond.</p></div><div class="panel"><h2>Réussite par étape</h2>${table([['Étape', (x) => x[0]], ['Actifs', (x) => num(x[1].active ?? 0)], ['En attente', (x) => num(x[1].pending ?? 0)], ['Réussis', (x) => num(x[1].passed ?? 0)], ['Perdus', (x) => num(x[1].failed ?? 0)], ['Taux de réussite', (x) => rate(x[1])]], [['Essai', stage('trial', 1)], ['Phase 1', stage('challenge', 1)], ['Phase 2', stage('challenge', 2)], ['Récompensé', stage('rewarded', 1)]], '')}</div><div class="panel"><h2>Pages vues, 30 jours</h2>${table([['Page', (v) => v.page], ['Vues', (v) => num(v.views)]], s.visits, 'Aucune visite.')}<p class="soft small">Compteur sans cookie ni adresse IP. Il compte des pages, pas des personnes.</p></div><div class="panel"><h2>30 derniers jours</h2><div class="scroll">${table([['Jour', (d) => date(`${d.day}T12:00:00Z`)], ['Inscriptions', (d) => num(d.signups)], ['Commandes payées', (d) => num(d.orders)]], s.days.filter((d) => d.signups || d.orders).reverse(), 'Aucune activité.')}</div></div>`;
    },
  },

  liste: {
    title: (name) => titles[name] ?? 'Liste',
    load: async (name) => {
      if (!titles[name]) throw new ApiError(404);
      const f = filters();
      const offset = Number(f.get('offset') ?? 0);
      const q = new URLSearchParams({ limit: PAGE, offset, ...(f.get('status') && { status: f.get('status') }), ...(f.get('search') && { search: f.get('search') }) });
      return { name, offset, status: f.get('status'), search: f.get('search') ?? '', rows: (await get(`/v1/admin/lists/${name}?${q}`)).rows };
    },
    view: ({ name, rows, search, offset, status: st }) => {
      const hidden = ['id', 'account', 'order', 'target_id', 'started', 'test', 'updated_at', 'stop_loss', 'take_profit'];
      const keys = rows.length ? Object.keys(rows[0]).filter((x) => !hidden.includes(x) && rows.some((r) => r[x] !== null)) : [];
      const link = (o) => `#/liste/${name}?${new URLSearchParams({ ...(st && { status: st }), ...(search && { search }), offset: o })}`;
      return html`<div class="head"><h1>${titles[name]}</h1>${isAdmin() ? html`<a class="btn s o" href="${API}/v1/admin/export/${name}" download>Exporter en CSV</a>` : ''}</div>${name === 'contests' && isAdmin() ? contestForm() : ''}<form class="row" id="f"><label class="field" style="flex:1 1 260px">E-mail ou numéro<input name="search" value="${search}" minlength="2" maxlength="100"></label><button class="btn">Chercher</button>${st || search ? html`<a class="btn o" href="#/liste/${name}">Tout voir</a>` : ''}</form><p class="msg" id="flash" role="status"></p><div class="panel adm"><div class="scroll">${rows.length ? html`<table><thead><tr>${rowActions[name] ? html`<th></th>` : ''}${keys.map((x) => html`<th>${heads[x] ?? x}</th>`)}</tr></thead><tbody>${rows.map((r) => html`<tr>${rowActions[name] ? html`<td>${rowActions[name](r)}</td>` : ''}${keys.map((x) => html`<td>${cell(name, x, r)}</td>`)}</tr>`)}</tbody></table>` : empty('Rien à afficher.')}</div></div><div class="row">${offset ? html`<a class="btn s o" href="${link(Math.max(0, offset - PAGE))}">Page précédente</a>` : ''}${rows.length === PAGE ? html`<a class="btn s o" href="${link(offset + PAGE)}">Page suivante</a>` : ''}</div>`;
    },
    bind: (name) => {
      $('f').addEventListener('submit', (e) => {
        e.preventDefault();
        go(`/liste/${name}?${new URLSearchParams({ search: e.target.elements.search.value.trim() })}`);
      });
      all('[data-do]').forEach((b) =>
        b.addEventListener('click', () => {
          const [what, how, id] = b.dataset.do.split(':');
          confirmed(b, () => act(b, async () => (await doIt[what](how, id), render())));
        }),
      );
      onSubmit($('contest'), async (b) => (await post('/v1/admin/contests', { name: b.name, startsAt: new Date(b.startsAt).toISOString(), endsAt: new Date(b.endsAt).toISOString(), places: Number(b.places) }), render()));
    },
  },

  client: {
    title: 'Fiche client',
    load: (id) => get(`/v1/admin/users/${id}`),
    view: ({ user: u, accounts, orders }) => html`<a href="#/liste/users">Clients</a><div class="head"><h1>${u.displayName}</h1><span class="st st-${u.status === 'active' ? 'active' : 'failed'}">${u.status === 'active' ? 'Actif' : 'Suspendu'}</span></div><div class="grid g2"><div class="panel"><dl><div><dt>E-mail</dt><dd>${u.email}${u.emailVerifiedAt ? '' : ' (non vérifié)'}</dd></div><div><dt>Pays</dt><dd>${u.country ?? '—'}</dd></div><div><dt>Inscrit le</dt><dd>${date(u.createdAt)}</dd></div><div><dt>Rôle</dt><dd>${u.role}</dd></div><div><dt>VIP</dt><dd>${['Non', 'VIP', 'VIP Elite'][u.vipLevel]}</dd></div><div><dt>Double authentification</dt><dd>${u.twoFactorAt ? 'Oui' : 'Non'}</dd></div></dl></div><form class="panel" id="kyc"><h2>Identité : ${word('identity', u.identityStatus).toLowerCase()}</h2><p class="soft">Notez ici le résultat du contrôle fait en dehors de cette application. Ne recopiez aucun document.</p><div class="row"><button class="btn s" value="verified">Vérifiée</button><button class="btn s o" value="pending">En cours</button><button class="btn s sell" value="rejected">Refusée</button></div><p class="msg" role="status"></p></form>${
      isAdmin() ? html`<form class="panel" id="access"><h2>Accès</h2><label class="field">Rôle<select name="role">${['trader', 'support', 'admin'].map((r) => html`<option ${r === u.role ? html`selected` : ''}>${r}</option>`)}</select></label><div class="row"><button class="btn s" value="role">Changer le rôle</button><button class="btn s sell" value="${u.status === 'active' ? 'suspended' : 'active'}">${u.status === 'active' ? 'Suspendre le client' : 'Réactiver le client'}</button></div><p class="fine">Les sessions du client se ferment aussitôt.</p><p class="msg" role="status"></p></form><form class="panel" id="bon"><h2>Donner un bon</h2><div class="fields">${field('Réduction en %', 'percent', html`type="number" min="1" max="100" value="20" required`)}${field('Offre précise, facultatif', 'offerCode', html`placeholder="deux-50000"`)}</div>${field('Raison', 'reason', html`required minlength="3" maxlength="60"`)}<button class="btn s">Donner</button><p class="msg" role="status"></p></form>` : ''
    }</div><h2>Comptes</h2><div class="panel">${table([['Compte', (a) => html`<a href="#/compte/${a.id}">${a.label}</a>`], ['État', (a) => status('account', a.status)], ['Solde', (a) => usd(a.simulatedBalance)], ['Créé le', (a) => date(a.createdAt)]], accounts, 'Aucun compte.')}</div><h2>Commandes</h2><div class="panel">${table([['Offre', (o) => o.offer], ['Montant', (o) => eur(o.amountCents)], ['État', (o) => status('order', o.status)], ['Date', (o) => date(o.createdAt)]], orders, 'Aucune commande.')}</div>`,
    bind: (id) => {
      onSubmit($('kyc'), async (_b, value) => (await post(`/v1/admin/users/${id}/identity`, { status: value }), render()));
      onSubmit($('access'), async (b, value) => {
        await api('PATCH', `/v1/admin/users/${id}/${value === 'role' ? 'role' : 'status'}`, value === 'role' ? { role: b.role } : { status: value });
        await render();
      });
      onSubmit($('bon'), async (b) => (await post(`/v1/admin/users/${id}/vouchers`, { percentBps: Math.round(Number(b.percent) * 100), reason: b.reason, ...(b.offerCode && { offerCode: b.offerCode }) }), 'Bon donné.'));
    },
  },

  compte: {
    title: 'Compte simulé',
    load: (id) => get(`/v1/admin/accounts/${id}`),
    view: ({ account: a, metrics: m, positions, events, userId, syncError }) => html`<a href="#/liste/accounts">Comptes simulés</a><div class="head"><h1>${a.label}</h1>${status('account', a.status)}</div>${a.statusReason ? html`<p>${word('reason', a.statusReason)}</p>` : ''}${syncError ? html`<p class="neg">Dernière lecture ratée : ${syncError}</p>` : ''}<div class="panel">${kpi([['Solde', usd(m.balance)], ['Valeur', usd(m.equity)], ['Limite du jour', usd(m.dailyLossLimit)], ['Limite totale', usd(m.totalLossLimit)], ['Jours tradés', m.tradedDays], ['Meilleur jour', usd(m.bestDay)]])}<div><a href="#/client/${userId}">Voir le client</a></div></div>${
      isAdmin() ? html`<div class="grid g2">${a.statusReason === 'attente_validation' ? html`<form class="panel" id="ok"><h2>Ouvrir le compte récompensé</h2><p class="soft">Vérifiez le parcours et l'identité avant de valider.</p><div><button class="btn">Valider</button></div><p class="msg" role="status"></p></form>` : ''}${a.statusReason === 'attente_plateforme' ? html`<form class="panel" id="link"><h2>Relier un compte TradeLocker</h2><p class="soft">Créez d'abord le compte de démonstration avec un solde de ${usd(a.simulatedSize)}.</p><div class="fields">${field('Numéro du compte', 'platformAccountId', html`required`)}${field('accNum', 'accNum', html`type="number" min="0" required`)}</div>${field('Serveur', 'server')}<button class="btn s">Vérifier et relier</button><p class="msg" role="status"></p></form>` : ''}${['active', 'pending'].includes(a.status) ? html`<form class="panel" id="close"><h2>Fermer ce compte</h2>${field('Raison, gardée au journal', 'note', html`required minlength="3" maxlength="500"`)}<button class="btn s sell">Fermer le compte</button><p class="msg" role="status"></p></form>` : ''}</div>` : ''
    }<h2>Positions ouvertes</h2><div class="panel">${table([['Marché', (p) => p.symbol], ['Sens', (p) => (p.side === 'buy' ? 'Achat' : 'Vente')], ['Lots', (p) => num(p.lots, 2)], ['Entrée', (p) => p.openPrice], ['Résultat', (p) => (p.pnl === null ? '—' : signed(p.pnl))]], positions, 'Aucune position ouverte.')}</div><h2>Événements</h2><div class="panel">${table([['Date', (e) => time(e.at)], ['Événement', (e) => html`<b>${word('event', e.kind)}</b>`], ['Détail', (e) => Object.entries(e.data).map(([key, v]) => `${key} : ${word('reason', v)}`).join(', ')]], events, 'Aucun événement.')}</div>`,
    bind: (id) => {
      onSubmit($('ok'), async () => (await post(`/v1/admin/accounts/${id}/validate`), render()));
      onSubmit($('link'), async (b) => (await post(`/v1/admin/accounts/${id}/link`, { ...b, accNum: Number(b.accNum) }), render()));
      onSubmit($('close'), async (b) => (await post(`/v1/admin/accounts/${id}/close`, b), render()));
    },
  },

  versement: {
    title: 'Versement',
    load: async (id) => ({ p: (await get(`/v1/admin/lists/payouts?search=${id}`)).rows[0], to: isAdmin() ? (await get(`/v1/admin/payouts/${id}`)).payout.destination : null }),
    view: ({ p, to }) => (p ? html`<a href="#/liste/payouts">Versements</a><div class="head"><h1>Versement de ${usd(p.amount_usd)}</h1>${status('payout', p.status)}</div><div class="panel"><dl><div><dt>Client</dt><dd>${p.email}</dd></div><div><dt>Gain simulé</dt><dd>${usd(p.gain_usd)}</dd></div><div><dt>Demandé le</dt><dd>${time(p.at)}</dd></div><div><dt>Compte</dt><dd><a href="#/compte/${p.account}">Contrôler le parcours</a></dd></div>${to ? html`<div><dt>Envoyer par</dt><dd>${word('payoutKind', to.kind)}</dd></div><div><dt>Adresse</dt><dd style="overflow-wrap:anywhere">${to.address}</dd></div><div><dt>Titulaire</dt><dd>${to.holder}</dd></div>` : ''}</dl></div>${
      p.status === 'requested' || p.status === 'approved' ? html`<form class="panel" id="f"><p>Aucun virement n'est lancé par la plateforme. Faites-le à la main, puis notez sa référence.</p>${p.status === 'approved' ? html`${field('Référence du virement', 'reference', html`maxlength="100"`)}<div><button class="btn s" value="pay">Marquer payé</button></div>` : html`<div><button class="btn s" value="approve">Accepter</button></div>`}${field('Raison du refus', 'note', html`maxlength="500"`)}<div><button class="btn s sell" value="reject">Refuser</button></div><p class="msg" role="status"></p></form>` : ''
    }` : empty('Versement introuvable.')),
    bind: (id) => onSubmit($('f'), async (b, action) => (await post(`/v1/admin/payouts/${id}/review`, { action, ...(action === 'pay' && { reference: b.reference }), ...(action === 'reject' && { note: b.note }) }), render())),
  },

  rembourse: {
    title: 'Remboursement fait',
    view: () => html`<a href="#/liste/refunds">Remboursements</a><h1>Remboursement fait à la main</h1><form class="panel" id="f"><p>Notez-le seulement après l'envoi depuis la page du prestataire. Le client reçoit alors son avoir.</p>${field('Référence de l’envoi', 'reference', html`minlength="3" maxlength="120" required`)}<div><button class="btn s">Confirmer</button></div><p class="msg" role="status"></p></form>`,
    bind: (id) => onSubmit($('f'), async (b) => (await post(`/v1/admin/refunds/${id}/review`, { action: 'confirm', reference: b.reference }), go('/liste/refunds'))),
  },

  rembourser: {
    title: 'Remboursement',
    load: async (id) => ({ o: (await get(`/v1/admin/lists/orders?search=${id}`)).rows[0] }),
    view: ({ o }) => (o ? html`<a href="#/liste/orders">Commandes</a><h1>Rembourser ${o.email}</h1><form class="panel" id="f"><p>Commande de ${eur(o.amount_eur * 100)}. Le compte s'arrête quand le remboursement est accepté.</p>${field('Montant en euros', 'amount', html`type="number" step="0.01" min="0.01" max="${o.amount_eur}" value="${o.amount_eur}" required`)}${field('Raison', 'reason', html`required minlength="3" maxlength="500"`)}<div><button class="btn">Créer la demande</button></div><p class="msg" role="status"></p></form>` : empty('Commande introuvable.')),
    bind: (id) => onSubmit($('f'), async (b) => (await post(`/v1/admin/orders/${id}/refund`, { amountCents: Math.round(Number(b.amount) * 100), reason: b.reason }), go('/liste/refunds?status=requested'))),
  },

  ticket: {
    title: 'Conversation',
    load: (id) => get(`/v1/admin/tickets/${id}`),
    view: ({ ticket: t, messages }) => html`<a href="#/liste/tickets">Support</a><div class="head"><h1>${t.subject}</h1>${status('ticket', t.status)}</div><p><a href="#/client/${t.userId}">${t.email}</a></p><div class="panel talk">${messages.map((m) => html`<div class="${m.fromStaff ? 'mine' : ''}"><small>${m.fromStaff ? 'Équipe' : 'Client'}, ${time(m.createdAt)}</small>${m.body}</div>`)}</div><form class="form" id="f"><label class="field">Réponse<textarea name="message" maxlength="4000"></textarea></label><div class="row"><button class="btn" value="send">Répondre</button><button class="btn o" value="close">Fermer la conversation</button></div><p class="msg" role="status"></p></form>`,
    bind: (id) => onSubmit($('f'), async (b, value) => (await (value === 'close' ? post(`/v1/admin/tickets/${id}/close`) : post(`/v1/admin/tickets/${id}/messages`, b)), render())),
  },

  agents: {
    title: 'Agents',
    load: async () => ({ ...(await get('/v1/admin/agents')), jobs: (await get('/v1/admin/jobs')).jobs }),
    view: ({ stopped, agents, jobs }) => html`<h1>Agents et tâches</h1><div class="panel ${stopped ? '' : 'pale'}"><div class="head"><div><h2>${stopped ? 'Tous les agents sont arrêtés' : 'Les agents activés peuvent travailler'}</h2><p class="soft">L'arrêt d'urgence bloque aussitôt toute nouvelle action.</p></div><button class="btn ${stopped ? 'o' : ''}" type="button" id="stop">${stopped ? 'Autoriser les agents' : 'Arrêt d’urgence'}</button></div><p class="msg" role="status"></p></div><div class="grid g2">${agents.map((a) => html`<form class="panel" data-agent="${a.key}"><div class="head"><h2>${a.name}</h2><span class="st st-${a.enabled ? 'active' : 'closed'}">${a.enabled ? 'Activé' : 'Désactivé'}</span></div><p class="soft">${a.connected ? 'Règles fixes, sans modèle d’IA et sans coût. Il lit et signale seulement.' : 'Prévu avec un modèle d’IA, qui n’est pas relié. Il ne peut pas être activé.'}</p><dl>${a.permissions.map((p) => html`<div><dt>${p.name.replaceAll('_', ' ')}</dt><dd>${{ direct: 'Autorisé', approval: 'Avec votre accord', never: 'Interdit' }[p.mode]}</dd></div>`)}<div><dt>Dépensé ce mois</dt><dd>${eur(a.spentCents)}</dd></div></dl>${field('Budget maximal par mois, en euros', 'budget', html`type="number" min="0" max="1000" step="1" value="${a.monthlyBudgetCents / 100}" required`)}<div class="row"><button class="btn s o" value="save">Enregistrer le budget</button>${a.connected ? html`<button class="btn s" value="toggle:${a.enabled ? 0 : 1}">${a.enabled ? 'Désactiver' : 'Activer'}</button>` : ''}</div><p class="msg" role="status"></p></form>`)}</div><h2>Tâches de fond</h2><div class="panel">${table([['Tâche', (j) => html`<b>${j.job}</b>`], ['Dernier passage réussi', (j) => time(j.lastOkAt)], ['Échecs de suite', (j) => j.failures], ['Dernière erreur', (j) => j.lastError ?? '—']], jobs, 'Le worker n’a pas encore travaillé.')}</div>`,
    bind: (_a, { stopped }) => {
      $('stop').addEventListener('click', (e) => act(e.target, async () => (await post('/v1/admin/agents/stop', { stopped: !stopped }), render())));
      all('[data-agent]').forEach((f) => onSubmit(f, async (b, value) => (await api('PATCH', `/v1/admin/agents/${f.dataset.agent}`, value === 'save' ? { monthlyBudgetCents: Math.round(Number(b.budget) * 100) } : { enabled: value === 'toggle:1' }), render())));
    },
  },
};

const contestForm = () => html`<details class="panel"><summary>Créer un concours</summary><form class="form" id="contest"><div class="fields">${field('Nom', 'name', html`required minlength="3" maxlength="80"`)}${field('Places', 'places', html`type="number" min="1" max="10000" value="500" required`)}${field('Début', 'startsAt', html`type="datetime-local" required`)}${field('Fin', 'endsAt', html`type="datetime-local" required`)}</div><div><button class="btn s">Créer</button></div><p class="msg" role="status"></p></form></details>`;

/** Deux clics pour une action qui ne s'annule pas. */
function confirmed(button, action) {
  if (button.dataset.sure) return action();
  button.dataset.sure = '1';
  const text = button.textContent;
  button.textContent = 'Confirmer ?';
  setTimeout(() => {
    delete button.dataset.sure;
    button.textContent = text;
  }, 4000);
}

function drawMenu(name, arg) {
  const current = { client: 'liste/users', compte: 'liste/accounts', versement: 'liste/payouts', rembourser: 'liste/refunds', rembourse: 'liste/refunds', ticket: 'liste/tickets' }[name] ?? (name === 'liste' ? `liste/${arg}` : name);
  const link = (key, label) => html`<a href="#/${key}" ${key === current ? html`aria-current="page"` : ''}>${label}</a>`;
  put($('nav'), html`${link('', 'Vue d’ensemble')}${Object.entries(titles).filter(([key]) => isAdmin() || !adminOnly.includes(key)).map(([key, label]) => link(`liste/${key}`, label))}${isAdmin() ? link('agents', 'Agents et tâches') : ''}<hr><a href="espace.html">Mon espace client</a>`);
}

async function render() {
  const [name = '', arg] = location.hash.replace(/^#\/?/, '').split('?')[0].split('/');
  const run = ++visit;
  $('side').classList.remove('open');
  $('burger').setAttribute('aria-expanded', 'false');
  try {
    me ??= (await get('/v1/auth/me')).user;
    if (me.role === 'trader') throw new ApiError(403, { error: { message: 'Cette page est réservée à l’équipe.' } });
    const page = Object.hasOwn(pages, name) ? pages[name] : null;
    if (!page) return go('/');
    const data = await page.load(arg);
    if (run !== visit) return;
    $('app').classList.remove('alone');
    drawMenu(name, arg);
    document.title = `${typeof page.title === 'function' ? page.title(arg) : page.title}, administration`;
    put(main, page.view(data));
    if (main.dataset.page !== location.hash) scrollTo(0, 0);
    main.dataset.page = location.hash;
    page.bind?.(arg, data);
  } catch (e) {
    if (run !== visit) return;
    if (e.status === 401) return void (location.href = 'espace.html#/connexion');
    if (!(e instanceof ApiError)) console.error(e);
    put(main, html`<h1>Impossible d’afficher cette page</h1><p class="soft">${e instanceof ApiError ? e.message : 'Une erreur est survenue.'}</p>${e.code === 'double_authentification_requise' ? html`<div><a class="btn s" href="espace.html#/profil">Activer la double authentification</a></div>` : html`<div><a class="btn s o" href="espace.html">Mon espace</a></div>`}`);
  }
}
$('burger').addEventListener('click', () => $('burger').setAttribute('aria-expanded', $('side').classList.toggle('open')));

if (API === null) put(main, html`<h1>Administration</h1><p class="soft">Cette page a besoin du serveur de Trade Capital, qui n'est pas en ligne ici.</p>`);
else {
  $('test').hidden = !window.TC_ENV.test;
  $('test').textContent = 'Version de test : comptes simulés, paiements fictifs.';
  addEventListener('hashchange', render);
  void render();
}
