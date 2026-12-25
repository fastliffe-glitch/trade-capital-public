import { $, API, act, all, api, ApiError, candles, check, countrySelect, curve, date, empty, eur, field, fail, get, html, kpi, meter, num, onSubmit, pc, post, put, say, signed, status, table, time, usd, word, words } from './commun.js';

const main = $('main');
let me = null;
let catalog = null;
let timers = [];
let visit = 0;

const go = (hash) => void (location.hash = hash);
const every = (ms, action) => timers.push(setInterval(() => document.hidden || action(), ms));
/** Ventes fermées : les prix et les règles restent visibles, et le client peut demander à être prévenu. */
const closedBox = () => html`<div class="panel pale"><h2>Les ventes ne sont pas encore ouvertes</h2><p>${me.marketing ? 'C’est noté : un e-mail vous préviendra à l’ouverture.' : 'Vous pouvez comparer les formules et recevoir un e-mail le jour de l’ouverture, avec nos nouveautés.'}</p><div class="row">${me.marketing ? '' : html`<button class="btn s" type="button" id="tell">Me prévenir</button>`}<a class="btn s o" href="#/essai">Essai gratuit</a></div><p class="msg" role="status"></p></div>`;
const methodNotes = { carte: 'Visa ou Mastercard.', paypal: 'Avec votre compte PayPal.', crypto: 'Envoyez le montant exact depuis votre portefeuille.' };
const names = { deux: '2 étapes', une: '1 étape', direct: 'Instant' };
const k = (v) => `${v / 1000}K`;
const nl = (s) => String(s).slice(0, 8).toUpperCase();

/** Mot de passe, et code si la double authentification est active : demandés avant une action sensible. */
const proof = () => html`${field('Mot de passe actuel', 'currentPassword', html`type="password" autocomplete="current-password" required`)}${me.twoFactor ? field('Code', 'code', html`autocomplete="one-time-code" maxlength="19" required`, 'Le code de votre application, ou un code de secours.') : ''}`;
const proofOf = (b) => ({ currentPassword: b.currentPassword, ...(b.code && { code: b.code }) });
const codesBox = (codes) => html`<h2>Vos codes de secours</h2><p>Gardez-les hors de votre téléphone. Chacun remplace une fois le code de l'application. Ils ne seront plus affichés.</p><p class="code sm">${codes.map((c) => html`${c}<br>`)}</p><div><button class="btn s" type="button" data-again>J'ai noté mes codes</button></div>`;

/* ---------- Pages sans connexion ---------- */
const publicPages = {
  connexion: {
    title: 'Se connecter',
    view: () => html`<h1>Se connecter</h1><form class="form" id="f">${field('Adresse e-mail', 'email', html`type="email" autocomplete="email" required`)}${field('Mot de passe', 'password', html`type="password" autocomplete="current-password" required`)}<div id="code" hidden>${field('Code', 'code', html`autocomplete="one-time-code" maxlength="19"`, 'Le code à 6 chiffres de votre application, ou un code de secours.')}</div><button class="btn full">Se connecter</button><p class="msg" role="status"></p></form><p><a href="#/mot-de-passe-oublie">Mot de passe oublié</a></p><p class="soft">Pas encore de compte ? <a href="#/inscription">Créer un compte</a></p>`,
    bind: () =>
      onSubmit($('f'), async ({ code, ...body }) => {
        try {
          await post('/v1/auth/login', { ...body, ...(code && { code }) });
        } catch (err) {
          if (err.code !== 'code_requis') throw err;
          $('code').hidden = false;
          $('f').elements.code.focus();
          return 'Entrez le code de votre application.';
        }
        await enter();
      }),
  },
  inscription: {
    title: 'Créer un compte',
    view: () => html`<h1>Créer un compte</h1><p class="soft">Vous pourrez lancer un essai gratuit dès que votre adresse e-mail sera vérifiée.</p><form class="form" id="f"><div class="fields">${field('Prénom', 'first', html`autocomplete="given-name" maxlength="28" required`)}${field('Nom', 'last', html`autocomplete="family-name" maxlength="30" required`)}</div>${field('Adresse e-mail', 'email', html`type="email" autocomplete="email" required`)}${field('Mot de passe', 'password', html`type="password" autocomplete="new-password" minlength="12" required`, '12 caractères au moins.')}${countrySelect('')}${check('terms', html`J'ai 18 ans ou plus, et j'accepte les <a href="index.html#legal" target="_blank" rel="noopener">conditions</a>. Je comprends que les comptes sont simulés.`)}${check('marketing', 'Je veux recevoir les nouveautés par e-mail. Facultatif.', false)}<button class="btn full">Créer mon compte</button><p class="msg" role="status"></p></form><p class="soft">Déjà un compte ? <a href="#/connexion">Se connecter</a></p>`,
    bind: () =>
      onSubmit($('f'), async (b) => {
        await post('/v1/auth/register', { email: b.email, password: b.password, displayName: `${b.first} ${b.last}`, country: b.country, ageConfirmed: true, marketing: b.marketing === 'on' });
        await enter();
      }),
  },
  'mot-de-passe-oublie': {
    title: 'Mot de passe oublié',
    view: () => html`<h1>Mot de passe oublié</h1><p class="soft">Nous envoyons un lien à votre adresse. Il fonctionne pendant une heure.</p><form class="form" id="f">${field('Adresse e-mail', 'email', html`type="email" autocomplete="email" required`)}<button class="btn full">Recevoir le lien</button><p class="msg" role="status"></p></form><p><a href="#/connexion">Retour</a></p>`,
    bind: () => onSubmit($('f'), async (b) => (await post('/v1/auth/password/forgot', b), 'Si un compte existe avec cette adresse, le lien arrive dans quelques minutes.')),
  },
  'nouveau-mot-de-passe': {
    title: 'Nouveau mot de passe',
    view: () => html`<h1>Nouveau mot de passe</h1><form class="form" id="f">${field('Mot de passe', 'password', html`type="password" autocomplete="new-password" minlength="12" required`, '12 caractères au moins.')}<button class="btn full">Enregistrer</button><p class="msg" role="status"></p></form>`,
    bind: (token) => onSubmit($('f'), async (b) => (await post('/v1/auth/password/reset', { token, password: b.password }), go('/connexion'))),
  },
  'nouvelle-adresse': {
    title: 'Nouvelle adresse',
    load: async (token) => (await post('/v1/auth/change-email', { token }).then(() => (me = null), (e) => ({ error: e.message }))) ?? {},
    view: ({ error }) => (error ? html`<h1>Lien non valable</h1><p class="soft">${error}</p><p><a class="btn" href="#/">Ouvrir mon espace</a></p>` : html`<h1>Adresse changée</h1><p class="soft">Connectez-vous avec votre nouvelle adresse. Vos appareils ont été déconnectés.</p><p><a class="btn" href="#/connexion">Se connecter</a></p>`),
  },
  verifier: {
    title: 'Adresse vérifiée',
    load: async (token) => (await post('/v1/auth/verify-email', { token }).then(() => (me = null), (e) => ({ error: e.message }))) ?? {},
    view: ({ error }) => (error ? html`<h1>Lien non valable</h1><p class="soft">${error}</p><p><a class="btn" href="#/">Ouvrir mon espace</a></p>` : html`<h1>Adresse vérifiée</h1><p class="soft">Vous pouvez lancer votre essai gratuit.</p><p><a class="btn" href="#/">Continuer</a></p>`),
  },
};

/* ---------- Accueil de l'espace ---------- */
const accountCard = (a) => html`<a class="panel acc" href="#/compte/${a.id}"><div class="head"><h3>${a.label}</h3>${status('account', a.status)}</div>${kpi([['Solde simulé', usd(a.simulatedBalance)], ['Gain', signed(a.simulatedBalance - a.simulatedSize), a.simulatedBalance < a.simulatedSize]])}<p class="soft small">${a.statusReason ? word('reason', a.statusReason) : `${a.platformName ?? ''}${a.platformLogin ? `, compte ${a.platformLogin}` : ''}`}</p></a>`;
const verifyBox = () => html`<div class="panel pale"><h2>Vérifiez votre adresse e-mail</h2><p>Un lien a été envoyé à ${me.email}. Il est nécessaire pour lancer un essai ou acheter un challenge.</p><div class="row"><button class="btn s" type="button" data-resend>Renvoyer le lien</button></div><p class="msg" role="status"></p></div>`;

const pages = {
  '': {
    title: 'Mes comptes',
    load: async () => ({ list: (await get('/v1/accounts')).accounts }),
    view: ({ list }) => {
      const live = list.filter((a) => a.status === 'active' || a.status === 'pending');
      const old = list.filter((a) => !live.includes(a));
      return html`<div class="head"><h1>Bonjour ${me.displayName.split(' ')[0]}</h1><div class="row"><a class="btn s o" href="#/essai">Essai gratuit</a><a class="btn s" href="#/acheter">Nouveau challenge</a></div></div>${me.emailVerified ? '' : verifyBox()}${
        live.length
          ? html`<div class="grid g2">${live.map(accountCard)}</div>`
          : html`<div class="grid g2"><div class="panel"><h2>Commencer par un essai gratuit</h2><p class="soft">14 jours sur un compte simulé, avec les mêmes limites de perte qu'un challenge et un objectif réduit de moitié. Vous pouvez recommencer sans limite.</p><div><a class="btn" href="#/essai">Lancer mon essai</a></div></div><div class="panel"><h2>Passer un challenge</h2><p class="soft">Choisissez une formule et une taille. Toutes les règles s'affichent avant le paiement.</p><div><a class="btn o" href="#/acheter">Choisir mon compte</a></div></div></div>`
      }${old.length ? html`<h2>Comptes terminés</h2><div class="grid g2">${old.map(accountCard)}</div>` : ''}`;
    },
  },

  essai: {
    title: 'Essai gratuit',
    load: async () => ({ catalog: await offers(), list: (await get('/v1/accounts')).accounts }),
    view: ({ catalog: c, list }) => {
      const running = list.find((a) => a.kind === 'trial' && a.status === 'active');
      return html`<h1>Essai gratuit</h1>${me.emailVerified ? '' : verifyBox()}<div class="grid g21"><form class="panel" id="f"><h2>Choisissez votre compte</h2>${running ? html`<p>Votre essai en cours sera terminé et remplacé.</p>` : ''}${chooser(c, true)}<div class="v"><b>Plateforme</b><p class="soft small">Simulateur Trade Capital. Le marché est fictif : ses prix ne suivent aucun vrai cours.</p></div><button class="btn full">Lancer mon essai gratuit</button><p class="msg" role="status"></p></form><div class="panel"><h2>Votre essai</h2><div id="rules"></div><p class="soft small">L'essai se termine après 14 jours, si l'objectif est atteint, si une limite est dépassée, ou après 7 jours sans première position. Il ne donne droit à aucun versement.</p></div></div>`;
    },
    bind: (_a, { catalog: c }) => {
      const f = $('f');
      const draw = () => put($('rules'), ruleList(pick(c, f), true));
      bindChooser(f, c, draw);
      onSubmit(f, async () => {
        const o = pick(c, f);
        const { account } = await post('/v1/accounts', { formula: o.rules.formula, size: o.simulatedSize });
        go(`/compte/${account.id}`);
      });
    },
  },

  acheter: {
    title: 'Nouveau challenge',
    load: async (code) => {
      const c = await offers();
      const { orders } = await get('/v1/orders');
      const wanted = c.offers.find((o) => o.code === code && o.priceCents !== null);
      return { catalog: c, wanted, first: !orders.some((o) => o.status === 'paid' || o.status === 'refunded') };
    },
    view: ({ catalog: c, first, wanted }) => {
      const welcome = c.offers.find((o) => o.kind === 'welcome');
      return html`<h1>Nouveau challenge</h1>${me.emailVerified ? '' : verifyBox()}${c.salesOpen ? '' : closedBox()}${
        first && welcome ? html`<div class="offer"><div><h3>Votre premier challenge</h3><p class="oline">${usd(welcome.simulatedSize)} simulés pour ${eur(welcome.priceCents)}</p><p class="fine">2 étapes, une fois par personne, identité vérifiée avant l'ouverture. Gains versés limités à ${usd(welcome.payoutCap)} au total, puis le compte ferme.</p></div>${c.salesOpen ? html`<button class="btn" type="button" data-offer="${welcome.code}">Profiter de l'offre</button>` : ''}</div>` : ''
      }<div class="grid g21"><form class="panel" id="f"><h2>Choisissez votre compte</h2>${chooser(c, false, wanted)}<div class="price" id="price"></div><button class="btn full" id="buy" ${c.salesOpen ? '' : html`hidden`}>Continuer</button><p class="msg" role="status"></p></form><div class="panel"><h2>Les règles</h2><div id="rules"></div></div></div>`;
    },
    bind: (code, { catalog: c, wanted, first }) => {
      const f = $('f');
      const start = async (offer) => go(`/commande/${(await post('/v1/orders', { offer })).order.id}`);
      bindChooser(f, c, () => {
        const o = pick(c, f);
        put($('rules'), ruleList(o));
        put($('price'), html`<div><span>Compte simulé ${usd(o.simulatedSize)}</span><b class="num">${o.priceCents === null ? 'Bientôt' : eur(o.priceCents)}</b></div><span>${o.priceCents === null ? 'Pas encore en vente' : 'Payé une fois'}</span>`);
        $('buy').disabled = o.priceCents === null;
      });
      $('tell')?.addEventListener('click', (e) => act(e.target, async () => (await api('PATCH', '/v1/profile', { marketing: true }), (me = null), render())));
      onSubmit(f, () => start(pick(c, f).code));
      all('[data-offer]').forEach((b) => b.addEventListener('click', () => act(b, () => start(b.dataset.offer))));
      // Arrivée depuis le site avec l'offre de bienvenue déjà choisie.
      if (c.salesOpen && wanted?.kind === 'welcome' && first && me.emailVerified) act(all('[data-offer]')[0], () => start(code));
    },
  },

  commande: {
    title: 'Ma commande',
    load: async (id) => ({ ...(await get(`/v1/orders/${id}`)), adv: await get('/v1/advantages'), c: await offers() }),
    view: ({ order: o, platforms, methods, adv, c, identityRequired, payment }) => {
      if (o.status !== 'draft' && o.status !== 'awaiting_payment') return html`<h1>Commande ${nl(o.id)}</h1><div class="panel"><p>Cette commande est ${word('order', o.status).toLowerCase()}.</p><div><a class="btn s" href="#/commandes">Voir mes commandes</a></div></div>`;
      const usable = adv.vouchers.filter((v) => v.usable && (!v.offerCode || v.offerCode === o.offer));
      const offer = c.offers.find((x) => x.code === o.offer);
      return html`<h1>Votre commande</h1>${payment?.status === 'failed' ? html`<p class="neg" role="status">Le paiement a été refusé. Vous pouvez essayer de nouveau.</p>` : ''}<form class="grid g21" id="f"><div class="grid"><div class="panel"><h2>Plateforme de trading</h2><div class="v">${platforms.map((p, i) => html`<label class="check"><input type="radio" name="platform" value="${p}" ${i ? '' : html`checked`}><span><b>${p === 'tradelocker' ? 'TradeLocker, compte de démonstration' : 'Simulateur Trade Capital'}</b><br><span class="soft">${p === 'tradelocker' ? 'Votre compte est créé par notre équipe, puis relié.' : 'Marché fictif, utilisé seulement pour les essais du projet.'}</span></span></label>`)}</div></div>${methods.length ? html`<div class="panel"><h2>Moyen de paiement</h2><div class="v">${methods.map((m) => html`<label class="check"><input type="radio" name="method" value="${m}" ${m === (payment?.method ?? methods[0]) ? html`checked` : ''}><span><b>${word('method', m)}</b><br><span class="soft">${methodNotes[m]}</span></span></label>`)}</div></div>` : ''}<div class="panel"><h2>Facturation</h2><div class="fields">${field('Prénom', 'firstName', html`autocomplete="given-name" required maxlength="60"`)}${field('Nom', 'lastName', html`autocomplete="family-name" required maxlength="60"`)}<div class="all">${field('Adresse', 'address', html`autocomplete="street-address" required maxlength="200"`)}</div>${field('Code postal', 'postalCode', html`autocomplete="postal-code" required maxlength="20"`)}${field('Ville', 'city', html`autocomplete="address-level2" required maxlength="80"`)}<div class="all">${countrySelect(me.country)}</div></div></div>${
        o.kind === 'welcome' ? '' : html`<div class="panel"><h2>Réduction</h2>${usable.length ? html`<label class="field">Mes bons<select name="voucherId"><option value="">Aucun</option>${usable.map((v) => html`<option value="${v.id}">${v.percentBps === 10000 ? 'Challenge offert' : `${pc(v.percentBps)} de réduction`}</option>`)}</select></label>` : ''}${field('Code de parrainage', 'referralCode', html`maxlength="8" autocomplete="off"`)}<div><button class="btn s o" type="button" id="apply">Appliquer</button></div><p class="fine" id="dmsg" role="status"></p></div>`
      }</div><div class="panel"><h2>${o.label}</h2>${ruleList(offer)}<div class="price"><div><span>Total TTC, payé une fois</span><b class="num" id="total">${eur(o.amountCents)}</b></div></div><p class="small">Total versé limité à ${usd(offer.payoutCap)}, puis le compte ferme. Vous pouvez perdre la totalité du prix payé.${identityRequired ? ' Votre identité sera vérifiée avant l’ouverture du compte.' : ''}</p>${check('acceptTerms', html`J'accepte les <a href="index.html#legal" target="_blank" rel="noopener">conditions et les règles du challenge</a>.`)}${check('understandSimulated', 'Je comprends que le compte est simulé et que je peux perdre le prix payé.')}${check('earlyStart', 'Je veux commencer tout de suite. Si je change d’avis dans les 14 jours, une partie du prix sera gardée pour les jours tradés.', false)}<button class="btn full" ${o.paymentAvailable ? '' : html`disabled`}>Commander et payer</button><p class="msg" role="status"></p><p class="fine">${o.paymentAvailable ? 'Paiement de TEST : aucun argent réel n’est débité.' : 'Le paiement n’est pas ouvert.'}</p><button class="btn text" type="button" id="cancel">Annuler cette commande</button></div></form>`;
    },
    bind: (id, { order: o, billing }) => {
      const f = $('f');
      if (!f) return;
      // Après un paiement refusé, l'adresse déjà donnée est remise.
      for (const [key, v] of Object.entries(billing ?? {})) if (f.elements[key]) f.elements[key].value = v;
      const discount = () => {
        const [referralCode, voucherId] = [f.elements.referralCode?.value.trim().toUpperCase(), f.elements.voucherId?.value];
        return { ...(referralCode && { referralCode }), ...(voucherId && { voucherId }) };
      };
      const quote = async () => {
        try {
          const q = await post(`/v1/orders/${id}/quote`, discount());
          $('total').textContent = eur(q.amountCents);
          say($('dmsg'), q.discount ? `Réduction appliquée : ${eur(q.listCents - q.amountCents)}.` : '');
        } catch (err) {
          $('total').textContent = eur(o.listCents);
          fail($('dmsg'), err);
        }
      };
      $('apply')?.addEventListener('click', quote);
      f.elements.voucherId?.addEventListener('change', quote);
      $('cancel').addEventListener('click', (e) => act(e.target, async () => (await post(`/v1/orders/${id}/cancel`), go('/acheter'))));
      onSubmit(f, async (b) => {
        const { platform, method, firstName, lastName, address, postalCode, city, country } = b;
        const { url } = await post(`/v1/orders/${id}/checkout`, { platform, method: method ?? 'carte', billing: { firstName, lastName, address, postalCode, city, country }, acceptTerms: true, understandSimulated: true, earlyStart: b.earlyStart === 'on', ...discount() });
        // Seule l'adresse donnée par le serveur est suivie, et seulement vers une vraie page web.
        if (/^https?:\/\//.test(url)) location.href = url;
      });
    },
  },

  paiement: {
    title: 'Paiement',
    load: (id) => get(`/v1/orders/${id}`),
    view: ({ order: o, accountId }) =>
      o.status === 'paid'
        ? html`<h1>Commande confirmée</h1><div class="panel"><h2>${o.label}</h2><p class="soft">Paiement de test : aucun argent n'a été débité. La confirmation part aussi par e-mail.</p><div class="row"><a class="btn" href="#/compte/${accountId}">Ouvrir mon compte</a><a class="btn o" href="#/commandes">Voir ma facture</a></div></div>`
        : o.status === 'awaiting_payment'
          ? html`<h1>Confirmation en cours</h1><p class="soft">Nous attendons la réponse du prestataire de paiement. Cette page se met à jour toute seule.</p>`
          : html`<h1>Paiement non terminé</h1><p class="soft">État de la commande : ${word('order', o.status).toLowerCase()}.</p><div><a class="btn" href="#/commande/${o.id}">Revenir à la commande</a></div>`,
    bind: (id, { order }) => {
      if (order.status === 'awaiting_payment') every(2000, async () => (await get(`/v1/orders/${id}`)).order.status !== 'awaiting_payment' && render());
    },
  },

  compte: {
    title: 'Mon compte',
    load: async (id) => ({ ...(await get(`/v1/accounts/${id}`)), h: await get(`/v1/accounts/${id}/history`), id }),
    view: accountPage,
    bind: bindAccount,
  },

  versements: {
    title: 'Versements',
    load: async () => ({ ...(await get('/v1/payouts')), list: (await get('/v1/accounts')).accounts, method: (await get('/v1/profile/payout-method')).method }),
    view: ({ available, payouts, list, method }) => html`<h1>Versements</h1>${
      available.length
        ? html`<div class="grid g2">${available.map((q) => html`<div class="panel"><h2>${list.find((a) => a.id === q.accountId)?.label}</h2>${kpi([['Gain simulé', usd(q.gain)], ['Versement possible', usd(q.amount)], ['Reste avant le plafond', usd(q.remainingCap)]])}<p class="soft">${q.blocker ?? 'Tout est en ordre. Pendant le contrôle, le trading est arrêté sur ce compte.'}</p><div><button class="btn" type="button" data-payout="${q.accountId}" ${q.blocker ? html`disabled` : ''}>Demander ${q.blocker ? 'un versement' : usd(q.amount)}</button></div><p class="msg" role="status"></p></div>`)}</div>`
        : html`<div class="panel"><p>Les versements concernent les comptes récompensés, après la réussite d'un challenge. La première demande est possible 14 jours après la première position.</p></div>`
    }<form class="panel" id="m"><h2>Où recevoir vos versements</h2><p>${method ? html`${word('payoutKind', method.kind)}, <b>${method.address}</b>, au nom de ${method.holder}.` : 'Rien n’est encore choisi.'}</p><details ${method ? '' : html`open`}><summary>${method ? 'Changer' : 'Choisir'}</summary><div class="form"><label class="field">Moyen<select name="kind">${Object.entries(words.payoutKind).map(([key, label]) => html`<option value="${key}">${label}</option>`)}</select></label>${field('Adresse ou IBAN', 'address', html`autocomplete="off" spellcheck="false" maxlength="120" required`, 'Copiez-la, ne la tapez pas. Un envoi vers une mauvaise adresse ne se récupère pas.')}${field('Nom du titulaire', 'holder', html`autocomplete="name" minlength="2" maxlength="120" required`, 'Le compte ou le portefeuille doit être à votre nom.')}${proof()}<div><button class="btn s">Enregistrer</button></div></div></details><p class="msg" role="status"></p></form><h2>Historique</h2><div class="panel">${table([['Date', (p) => date(p.createdAt)], ['Gain simulé', (p) => usd(p.gain)], ['Versement', (p) => html`<b>${usd(p.amount)}</b>`], ['État', (p) => status('payout', p.status)], ['Note', (p) => p.note ?? '']], payouts, 'Aucune demande pour le moment.')}</div>`,
    bind: () => {
      all('[data-payout]').forEach((b) => b.addEventListener('click', () => act(b, async () => (await post('/v1/payouts', { accountId: b.dataset.payout }), render()))));
      onSubmit($('m'), async (b) => (await post('/v1/profile/payout-method', { ...proofOf(b), method: { kind: b.kind, address: b.address, holder: b.holder } }), render()));
    },
  },

  commandes: {
    title: 'Commandes et factures',
    load: () => get('/v1/orders'),
    view: ({ orders }) => html`<h1>Commandes et factures</h1><p class="msg" id="flash" role="status"></p>${orders.length ? '' : empty('Aucune commande pour le moment.')}<div class="grid">${orders.map((o) => html`<div class="panel"><div class="head"><h2>${o.label}</h2>${status('order', o.status)}</div>${kpi([['Commande', nl(o.id)], ['Date', date(o.createdAt)], ['Montant', eur(o.amountCents)]])}${o.refund ? html`<p>Remboursement de ${eur(o.refund.amountCents)} : ${word('refund', o.refund.status).toLowerCase()}.</p>` : ''}<div class="row">${o.status === 'draft' || o.status === 'awaiting_payment' ? html`<a class="btn s" href="#/commande/${o.id}">Terminer la commande</a>` : ''}${o.documents.map((d) => html`<a class="btn s o" href="#/facture/${d.id}">${d.kind === 'invoice' ? 'Facture' : 'Avoir'} ${d.number}</a>`)}</div>${
      o.withdrawal?.eligible && !['requested', 'processing', 'succeeded'].includes(o.refund?.status) ? html`<details><summary>Renoncer au contrat ici</summary><p>Vous pouvez changer d'avis jusqu'au ${time(new Date(o.withdrawal.until).getTime() - 1000)}, sans donner de raison. ${o.withdrawal.tradedDays ? `Vous avez tradé ${o.withdrawal.tradedDays} jour(s) : un huitième du prix est gardé pour chacun.` : 'Aucune position ouverte : le remboursement est total.'} Montant remboursé : ${eur(o.withdrawal.amountCents)}. Le compte s'arrête quand le remboursement est accepté.</p><p><button class="btn s o" type="button" data-withdraw="${o.id}">Confirmer la rétractation</button></p></details>` : ''
    }<p class="msg" role="status"></p></div>`)}</div>`,
    bind: () => all('[data-withdraw]').forEach((b) => b.addEventListener('click', () => act(b, async () => (await post(`/v1/orders/${b.dataset.withdraw}/withdraw`), render())))),
  },

  facture: {
    title: 'Document',
    load: (id) => get(`/v1/invoices/${id}`),
    view: ({ invoice: i }) => html`<div class="head noprint"><a href="#/commandes">Retour</a><button class="btn s" type="button" id="print">Imprimer ou enregistrer en PDF</button></div><div class="bill"><div class="head"><h1>${i.kind === 'invoice' ? 'Facture' : 'Avoir'} ${i.number}</h1>${i.test ? html`<b>TEST, sans valeur comptable</b>` : ''}</div><div class="grid g2"><div><b>Vendeur</b><br>${i.seller.name || 'Société pas encore créée'}${i.seller.address ? html`<br>${i.seller.address}` : ''}${i.seller.id ? html`<br>${i.seller.id}` : ''}${i.seller.vat ? html`<br>TVA ${i.seller.vat}` : ''}</div><div><b>Client</b><br>${i.buyer.firstName} ${i.buyer.lastName}<br>${i.buyer.address}<br>${i.buyer.postalCode} ${i.buyer.city}, ${i.buyer.country}</div></div><dl><div><dt>Date</dt><dd>${date(i.issuedAt)}</dd></div><div><dt>${i.label}</dt><dd>${eur(i.amountCents)}</dd></div><div><dt>Total TTC</dt><dd><b>${i.kind === 'invoice' ? '' : '−'}${eur(i.amountCents)}</b></dd></div></dl><p class="fine">La TVA sera détaillée quand la société et son régime seront connus.</p></div>`,
    bind: () => $('print').addEventListener('click', () => print()),
  },

  avantages: {
    title: 'Parrainage et VIP',
    load: () => get('/v1/advantages'),
    view: ({ referral: r, vip, vouchers }) => html`<h1>Parrainage et VIP</h1><div class="grid g2"><div class="panel"><h2>Offrez 20 %. Recevez 20 %.</h2><p class="soft">Votre invité a 20 % sur son premier challenge au prix normal. Vous recevez un bon de 20 % après sa première position.</p><p class="code" id="refcode">${r.code}</p>${meter('Invités', r.used, r.max, `${r.used} sur ${r.max}`)}<div><button class="btn s" type="button" id="copy">Copier mon code</button></div><p class="msg" role="status"></p></div><div class="panel"><h2>Statut ${['Trader', 'VIP', 'VIP Elite'][vip.level]}</h2><p class="soft">${vip.level ? `Depuis le ${date(vip.since)}.` : 'VIP : 4 comptes amenés au plafond de versement, sans compte récompensé perdu depuis 4 mois. Le challenge de bienvenue ne compte pas.'}</p><dl><div><dt>Votre part des gains</dt><dd>${vip.level ? '90' : '80'} %</dd></div><div><dt>Total versé par compte, au plus</dt><dd>${[2, 4, 6][vip.level]} % du compte</dd></div><div><dt>Réduction permanente</dt><dd>${vip.level ? '10 %' : 'Aucune'}</dd></div></dl></div></div><h2>Mes bons</h2><div class="panel">${table([['Origine', (v) => ({ parrainage: 'Parrainage', concours: 'Concours', vip: 'VIP' })[v.reason] ?? v.reason], ['Avantage', (v) => (v.percentBps === 10000 ? `Challenge offert${v.offerCode ? ` ${k(Number(v.offerCode.split('-')[1]))}` : ''}` : `${pc(v.percentBps)} de réduction`)], ['Valable jusqu’au', (v) => date(v.expiresAt)], ['État', (v) => (v.usable ? 'Disponible' : 'Utilisé ou expiré')]], vouchers, 'Aucun bon pour le moment.')}</div>`,
    bind: () => $('copy').addEventListener('click', async (e) => say(e.target.closest('.panel').querySelector('.msg'), await navigator.clipboard.writeText($('refcode').textContent).then(() => 'Code copié.', () => 'Copie impossible ici. Sélectionnez le code pour le copier.'))),
  },

  concours: {
    title: 'Concours',
    load: async () => {
      const { open, contests } = await get('/v1/contests');
      const { accounts } = await get('/v1/accounts');
      const shown = contests.filter((c) => c.status !== 'planned').slice(0, 3);
      const boards = await Promise.all(shown.map((c) => get(`/v1/contests/${c.id}/ranking`)));
      return { open, contests, mine: accounts.filter((a) => a.kind === 'contest' && a.status === 'active'), boards: new Map(shown.map((c, i) => [c.id, boards[i].ranking])) };
    },
    view: ({ open, contests, mine, boards }) => html`<h1>Concours</h1><p class="soft">Gratuit et sans achat. Tout le monde trade un compte simulé de 50 000 $. Le classement suit le gain net en pourcentage, positions fermées, avec au moins 5 jours tradés.</p>${mine.length ? html`<div class="grid g2">${mine.map(accountCard)}</div>` : ''}${
      contests.length
        ? contests.map((c) => html`<div class="panel"><div class="head"><h2>${c.name}</h2><span class="soft">${c.taken} sur ${c.places} places</span></div><p class="soft">Du ${date(c.startsAt)} au ${date(c.endsAt)}</p>${open && c.status === 'open' && !mine.length ? html`<form class="row" data-join="${c.id}">${field('Pseudo affiché dans le classement', 'alias', html`minlength="3" maxlength="20" required`)}<button class="btn">Participer</button><p class="msg" role="status"></p></form>` : ''}${boards.has(c.id) ? table([['Rang', (r) => r.rank ?? '—'], ['Pseudo', (r) => r.alias], ['Gain net', (r) => html`<b>${pc(r.gainBps)}</b>`]], boards.get(c.id).slice(0, 20), 'Personne n’est encore classé.') : ''}</div>`)
        : html`<div class="panel"><p>Aucun concours n'est ouvert pour le moment.</p></div>`
    }`,
    bind: () => all('[data-join]').forEach((f) => onSubmit(f, async (b) => go(`/compte/${(await post(`/v1/contests/${f.dataset.join}/join`, b)).accountId}`))),
  },

  support: {
    title: 'Support',
    load: async (id) => (id ? get(`/v1/tickets/${id}`) : get('/v1/tickets')),
    view: (d) =>
      d.ticket
        ? html`<a href="#/support">Retour</a><div class="head"><h1>${d.ticket.subject}</h1>${status('ticket', d.ticket.status)}</div><div class="panel talk">${d.messages.map((m) => html`<div class="${m.fromStaff ? '' : 'mine'}"><small>${m.fromStaff ? 'Support' : 'Vous'}, ${time(m.createdAt)}</small>${m.body}</div>`)}</div>${d.ticket.status === 'closed' ? empty('Cette conversation est fermée.') : html`<form class="form" id="f"><label class="field">Votre message<textarea name="message" required maxlength="4000"></textarea></label><div><button class="btn">Envoyer</button></div><p class="msg" role="status"></p></form>`}`
        : html`<h1>Support</h1><div class="grid g2"><form class="panel" id="f"><h2>Écrire au support</h2>${field('Sujet', 'subject', html`required minlength="3" maxlength="120"`)}<label class="field">Votre message<textarea name="message" required maxlength="4000"></textarea></label><p class="fine">N'envoyez jamais de mot de passe ni de pièce d'identité ici.</p><button class="btn full">Envoyer</button><p class="msg" role="status"></p></form><div class="panel"><h2>Mes conversations</h2>${table([['Sujet', (t) => html`<a href="#/support/${t.id}">${t.subject}</a>`], ['État', (t) => status('ticket', t.status)], ['Dernier message', (t) => date(t.updatedAt)]], d.tickets, 'Aucune conversation.')}</div></div>`,
    bind: (id) => onSubmit($('f'), async (b) => (id ? (await post(`/v1/tickets/${id}/messages`, b), render()) : go(`/support/${(await post('/v1/tickets', b)).id}`))),
  },

  notifications: {
    title: 'Notifications',
    load: () => get('/v1/notifications'),
    view: ({ notifications: n }) => html`<h1>Notifications</h1><ul class="list">${n.map((x) => html`<li><b>${x.link ? html`<a href="${x.link}">${x.title}</a>` : x.title}</b><span>${x.body}</span><span class="small">${time(x.createdAt)}</span></li>`)}</ul>${n.length ? '' : empty('Aucune notification.')}`,
    bind: async () => {
      await post('/v1/notifications/read');
      put($('unread'), '');
    },
  },

  profil: {
    title: 'Profil et sécurité',
    load: () => get('/v1/profile'),
    view: ({ profile: p }) => html`<h1>Profil et sécurité</h1><div class="grid g2"><form class="panel" id="f"><h2>Profil</h2>${field('Nom affiché', 'displayName', html`value="${p.displayName}" required maxlength="60"`)}${countrySelect(p.country)}<label class="check"><input type="checkbox" name="marketing" ${p.marketing ? html`checked` : ''}><span>Recevoir les nouveautés par e-mail</span></label><button class="btn s">Enregistrer</button><p class="msg" role="status"></p></form><form class="panel" id="mail"><h2>Adresse e-mail</h2><p>${p.email}</p><details><summary>Changer d'adresse</summary><div class="form">${field('Nouvelle adresse', 'newEmail', html`type="email" autocomplete="email" required`)}${proof()}<div><button class="btn s">Envoyer le lien</button></div></div></details><p class="msg" role="status"></p></form><div class="panel"><h2>Identité</h2><p>${status('identity', p.identityStatus)}</p><p class="soft">Elle est demandée avant l'ouverture du compte de bienvenue ou d'un compte récompensé, et avant tout versement. Notre équipe vous écrit quand elle est nécessaire. N'envoyez aucun document sans cette demande.</p></div><div class="panel" id="tfa"><h2>Double authentification</h2>${p.twoFactor ? html`<p>${status('account', 'active')}</p><p class="soft">Un code de votre téléphone est demandé à chaque connexion.</p><details><summary>Refaire mes codes de secours</summary><form class="form" id="codes"><p class="soft">Les anciens ne marcheront plus.</p>${proof()}<div><button class="btn s">Créer dix codes</button></div><p class="msg" role="status"></p></form></details>` : html`<p class="soft">Un code de votre téléphone est demandé en plus du mot de passe. C'est la meilleure protection de votre compte.</p><div><button class="btn s" type="button" id="setup">Activer</button></div>`}<p class="msg" role="status"></p></div><form class="panel" id="pw"><h2>Mot de passe</h2>${field('Mot de passe actuel', 'currentPassword', html`type="password" autocomplete="current-password" required`)}${field('Nouveau mot de passe', 'newPassword', html`type="password" autocomplete="new-password" minlength="12" required`, '12 caractères au moins. Vos autres appareils seront déconnectés.')}<button class="btn s">Changer</button><p class="msg" role="status"></p></form><form class="panel" id="block"><h2>Faire une pause</h2><p class="soft">Bloquez vos propres achats de challenges. Ce blocage ne peut pas être raccourci.</p>${p.purchasesBlockedUntil && new Date(p.purchasesBlockedUntil) > new Date() ? html`<p>Achats bloqués jusqu'au ${date(p.purchasesBlockedUntil)}.</p>` : ''}<label class="field">Durée<select name="days"><option value="7">7 jours</option><option value="30">30 jours</option><option value="90">90 jours</option><option value="365">1 an</option></select></label><button class="btn s o">Bloquer mes achats</button><p class="msg" role="status"></p></form><div class="panel"><h2>Sessions</h2><p class="soft">Déconnectez tous les appareils, y compris celui-ci.</p><div><button class="btn s o" type="button" id="all">Tout déconnecter</button></div><p class="msg" role="status"></p></div><form class="panel" id="data"><h2>Mes données</h2><p class="soft">Téléchargez une copie de tout ce que nous avons sur vous.</p><details><summary>Demander ma copie</summary><div class="form">${proof()}<div><button class="btn s">Télécharger</button></div></div></details><p class="msg" role="status"></p></form>${me.role === 'trader' ? html`<form class="panel" id="del"><h2>Supprimer mon compte</h2><p class="soft">Vos comptes simulés s'arrêtent et vos données personnelles sont effacées. Seules les factures restent, le temps imposé par la loi.</p><details><summary>Supprimer</summary><div class="form">${proof()}${check('sure', 'Je comprends que c’est définitif.')}<div><button class="btn s o">Supprimer définitivement</button></div></div></details><p class="msg" role="status"></p></form>` : ''}</div>`,
    bind: () => {
      onSubmit($('f'), async (b) => {
        await api('PATCH', '/v1/profile', { displayName: b.displayName, country: b.country, marketing: b.marketing === 'on' });
        me = null;
        return 'Profil enregistré.';
      });
      const showCodes = (codes) => {
        put($('tfa'), codesBox(codes));
        $('tfa').querySelector('[data-again]').addEventListener('click', () => ((me = null), render()));
      };
      onSubmit($('mail'), async (b, _v, form) => {
        const { message } = await post('/v1/profile/email', { ...proofOf(b), newEmail: b.newEmail });
        form.reset();
        return message;
      });
      if ($('codes')) onSubmit($('codes'), async (b) => showCodes((await post('/v1/auth/2fa/backup-codes', proofOf(b))).backupCodes));
      onSubmit($('data'), async (b, _v, form) => {
        const url = URL.createObjectURL(new Blob([JSON.stringify(await post('/v1/profile/export', proofOf(b)), null, 2)], { type: 'application/json' }));
        Object.assign(document.createElement('a'), { href: url, download: 'mes-donnees-trade-capital.json' }).click();
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
        form.reset();
        return 'Copie téléchargée.';
      });
      if ($('del')) onSubmit($('del'), async (b) => {
        await post('/v1/profile/delete', { ...proofOf(b), sure: true });
        me = null;
        location.href = 'index.html';
      });
      onSubmit($('pw'), async (b, _v, form) => (await post('/v1/auth/password', b), form.reset(), 'Mot de passe changé.'));
      onSubmit($('block'), async (b) => (await post('/v1/profile/block-purchases', { days: Number(b.days) }), render()));
      $('all').addEventListener('click', (e) => act(e.target, async () => (await post('/v1/auth/logout-all'), leave())));
      $('setup')?.addEventListener('click', (e) =>
        act(e.target, async () => {
          const { secret, uri } = await post('/v1/auth/2fa/setup');
          put($('tfa'), html`<h2>Double authentification</h2><p>1. Ajoutez cette clé dans votre application de codes, ou <a href="${uri}">ouvrez-la sur ce téléphone</a>.</p><p class="code sm">${secret.match(/.{1,4}/g).join(' ')}</p><p>2. Entrez le code affiché.</p><form class="form" id="codef">${field('Code à 6 chiffres', 'code', html`inputmode="numeric" autocomplete="one-time-code" maxlength="6" required`)}<div><button class="btn s">Confirmer</button></div><p class="msg" role="status"></p></form><p class="fine">Gardez la clé dans un endroit sûr : elle sert aussi si vous changez de téléphone.</p>`);
          onSubmit($('codef'), async (b) => showCodes((await post('/v1/auth/2fa/enable', b)).backupCodes));
        }),
      );
    },
  },
};

/* ---------- Choix d'une formule et d'une taille ---------- */
const offers = async () => (catalog ??= await get('/v1/catalog'));
const standard = (c) => c.offers.filter((o) => o.kind === 'standard');
function chooser(c, trial, wanted) {
  const q = new URLSearchParams(location.hash.split('?')[1]);
  const chosen = wanted?.kind === 'standard' ? wanted : standard(c).find((o) => o.rules.formula === (q.get('f') ?? 'deux') && String(o.simulatedSize) === (q.get('s') ?? '25000'));
  const formula = chosen?.rules.formula ?? 'deux';
  return html`<div class="seg" role="radiogroup" aria-label="Formule">${Object.entries(names).map(([key, name]) => html`<label><input type="radio" name="formula" value="${key}" ${key === formula ? html`checked` : ''}>${name}</label>`)}</div><div class="sizes" role="radiogroup" aria-label="Taille du compte simulé" data-size="${chosen?.simulatedSize ?? 25000}" data-trial="${trial ? 1 : ''}"></div>`;
}
function bindChooser(form, c, draw) {
  const box = form.querySelector('.sizes');
  const sizes = () => {
    const list = standard(c).filter((o) => o.rules.formula === form.elements.formula.value).map((o) => o.simulatedSize);
    const wanted = Number(new FormData(form).get('size') ?? box.dataset.size);
    put(box, list.map((s) => html`<label><input type="radio" name="size" value="${s}" ${s === (list.includes(wanted) ? wanted : list[1]) ? html`checked` : ''} aria-label="${usd(s)}">${k(s)}</label>`));
  };
  form.addEventListener('change', (e) => {
    if (e.target.name === 'formula') sizes();
    draw();
  });
  sizes();
  draw();
}
const pick = (c, form) => standard(c).find((o) => o.rules.formula === form.elements.formula.value && o.simulatedSize === Number(new FormData(form).get('size')));
function ruleList(o, trial = false) {
  const [r, s] = [o.rules, o.simulatedSize];
  const of = (bps) => usd((s * bps) / 10_000);
  const targets = trial ? r.targetsBps.slice(0, 1).map((t) => t / 2) : r.targetsBps;
  return html`<dl class="num">${[
    ['Compte simulé', usd(s)],
    ['Objectif de gain', targets.length ? targets.map(of).join(' puis ') : 'Aucun'],
    ['Perte maximale par jour', of(r.dailyLossBps)],
    ['Perte maximale totale', of(r.maxLossBps) + (r.trail === 'none' ? '' : ', suiveuse')],
    ['Jours minimum', r.minTradingDays ? (trial ? Math.ceil(r.minTradingDays / 2) : `${r.minTradingDays} par phase`) : 'Aucun'],
    ...(r.bestDayBps ? [['Meilleur jour', `${pc(r.bestDayBps)} du gain au plus`]] : []),
    ...(trial ? [['Durée', '14 jours'], ['Versement', 'Aucun']] : [['Votre part des gains', pc(r.profitShareBps)], ['Total versé, au maximum', usd(o.payoutCap)]]),
  ].map(([a, b]) => html`<div><dt>${a}</dt><dd>${b}</dd></div>`)}</dl>`;
}

/* ---------- Page d'un compte ---------- */
function stages(a) {
  if (a.kind !== 'challenge' && a.kind !== 'rewarded') return '';
  const list = [...a.rules.targetsBps.map((_, i) => (a.rules.targetsBps.length > 1 ? `Phase ${i + 1}` : 'Challenge')), 'Compte récompensé'];
  const now = a.kind === 'rewarded' ? list.length - 1 : a.phase - 1;
  return html`<ol class="steps3">${list.map((s, i) => html`<li class="${i <= now ? 'on' : ''}">${s}</li>`)}</ol>`;
}
function accountPage(d) {
  const { account: a, h } = d;
  const waiting = a.status === 'pending';
  const simulator = a.platform === 'simulateur';
  const active = a.status === 'active';
  return html`<a href="#/">Mes comptes</a><div class="head"><h1>${a.label}</h1><span id="ast">${status('account', a.status)}</span></div>${stages(a)}<div id="end">${endBox(d)}</div>${
    waiting
      ? ''
      : html`<div class="panel"><div id="kpi"></div></div><div class="grid g21"><div class="grid">${active && simulator ? terminal() : ''}<div class="panel"><div class="head"><h2>Positions ouvertes</h2></div><div id="open"></div><p class="msg" id="flash" role="status"></p></div><div class="panel"><h2>Solde</h2><svg class="c" id="curve" role="img" aria-label="Évolution du solde simulé, avec l'objectif et la perte maximale"></svg></div></div><div class="grid"><div class="panel"><h2>Objectifs et limites</h2><div class="v" id="meters"></div></div><div class="panel"><h2>Votre accès</h2><dl><div><dt>Plateforme</dt><dd>${a.platformName}</dd></div><div><dt>Numéro de compte</dt><dd>${a.platformLogin ?? '—'}</dd></div>${a.platformServer ? html`<div><dt>Serveur</dt><dd>${a.platformServer}</dd></div>` : ''}<div><dt>Ouvert le</dt><dd>${date(a.startsAt)}</dd></div>${a.expiresAt ? html`<div><dt>Se termine le</dt><dd>${date(a.expiresAt)}</dd></div>` : ''}${a.syncedAt ? html`<div><dt>Dernière lecture</dt><dd id="synced">${time(a.syncedAt)}</dd></div>` : ''}</dl><p class="soft small">${simulator ? 'Marché fictif. Les prix ne suivent aucun vrai cours.' : 'Passez vos ordres dans TradeLocker. Cette page lit votre compte toutes les 30 secondes environ.'}</p></div></div></div><div class="panel"><h2>Jours de trading</h2><div id="cal"></div></div><div class="panel"><h2>Statistiques</h2>${kpi([['Positions fermées', h.stats.trades], ['Gagnantes', h.stats.winRate === null ? '—' : pc(Math.round(h.stats.winRate * 100) * 100)], ['Gain moyen', h.stats.averageWin === null ? '—' : usd(h.stats.averageWin)], ['Perte moyenne', h.stats.averageLoss === null ? '—' : usd(Math.abs(h.stats.averageLoss))], ['Gains ÷ pertes', h.stats.profitFactor === null ? '—' : num(h.stats.profitFactor, 2)]])}</div><div class="panel"><div class="tabs" role="group" aria-label="Historique"><button type="button" data-tab="trades" aria-pressed="true">Journal</button><button type="button" data-tab="orders" aria-pressed="false">Ordres</button><button type="button" data-tab="events" aria-pressed="false">Événements</button></div><div id="log"></div></div>`
  }`;
}
function endBox({ account: a, payoutPending }) {
  const box = (title, text, action = '') => html`<div class="panel pale"><h2>${title}</h2><p>${text}</p>${action && html`<div>${action}</div>`}</div>`;
  if (a.status === 'pending') return box(word('reason', a.statusReason), { attente_identite: 'Notre équipe vous écrit pour vérifier votre identité. Le compte s’ouvre ensuite.', attente_validation: 'Vous avez réussi le challenge. Nous contrôlons votre parcours, en général sous 1 à 4 jours ouvrés.', delai_retractation: `Vous avez choisi d’attendre la fin du délai. Ouverture prévue le ${date(a.startsAt)}.`, attente_plateforme: 'Notre équipe crée votre compte de démonstration sur TradeLocker.' }[a.statusReason] ?? '');
  if (a.status === 'failed') return box(word('reason', a.statusReason), 'Vos positions ont été fermées et ce compte est arrêté. Le détail se trouve dans les événements, plus bas.', html`<a class="btn s" href="#/essai">Lancer un essai gratuit</a>`);
  if (a.status === 'passed') return a.kind === 'trial' ? box('Essai réussi', 'Vous avez atteint l’objectif en respectant les règles. Un essai ne donne droit à aucun versement.', html`<a class="btn s" href="#/acheter">Choisir un challenge</a>`) : box('Étape réussie', 'La suite de votre parcours est dans vos comptes.', html`<a class="btn s" href="#/">Voir l’étape suivante</a>`);
  if (a.status === 'closed') return box('Compte terminé', word('reason', a.statusReason));
  if (payoutPending) return box('Versement en cours de contrôle', 'Le trading reprendra après le traitement de votre demande.', html`<a class="btn s" href="#/versements">Suivre ma demande</a>`);
  if (a.syncProblem) return box('Plateforme injoignable', 'Nous essayons de relire votre compte. Les derniers chiffres connus sont affichés.');
  return '';
}
const terminal = () => html`<div class="panel"><div class="head"><div class="seg" id="mk" role="group" aria-label="Marché"></div><b class="big num" id="px" style="font-size:18px"></b></div><svg class="c" id="ch" role="img" aria-label="Graphique en chandeliers d'un marché fictif"></svg><form id="ord" class="form"><div class="fields">${field('Volume en lots', 'lots', html`type="number" step="0.01" min="0.01" max="100" value="0.5" required`)}<div class="fields">${field('Stop', 'stopLoss', html`type="number" step="any" placeholder="Aucun"`)}${field('Objectif', 'takeProfit', html`type="number" step="any" placeholder="Aucun"`)}</div></div><div class="fields"><button class="btn" name="side" value="buy">Acheter</button><button class="btn sell" name="side" value="sell">Vendre</button></div><p class="msg" role="status"></p></form></div>`;
const side = (s) => (s === 'buy' ? 'Achat' : 'Vente');

function calendar(days) {
  if (!days.length) return empty('Aucun jour pour le moment.');
  const by = new Map(days.map((d) => [d.day, d]));
  const last = new Date(`${days.at(-1).day}T12:00:00Z`);
  const first = new Date(Date.UTC(last.getUTCFullYear(), last.getUTCMonth(), 1, 12));
  const count = new Date(Date.UTC(last.getUTCFullYear(), last.getUTCMonth() + 1, 0)).getUTCDate();
  const cells = Array.from({ length: count }, (_, i) => ({ n: i + 1, d: by.get(`${first.toISOString().slice(0, 8)}${String(i + 1).padStart(2, '0')}`) }));
  return html`<p class="soft small" style="margin-bottom:10px">${first.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' })}</p><div class="cal">${['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'].map((d) => html`<span>${d}</span>`)}${Array.from({ length: (first.getUTCDay() + 6) % 7 }, () => html`<div class="none"></div>`)}${cells.map(({ n, d }) => html`<div class="${d && (d.opened || d.pnl) ? (d.pnl < 0 ? 'loss' : 'win') : ''}">${n}${d && (d.opened || d.pnl) ? html`<b class="num">${signed(d.pnl)}</b>` : ''}</div>`)}</div>`;
}

function bindAccount(id, d) {
  if (d.account.status === 'pending') return;
  let data = d;
  let market = [];
  let bars = [];
  let symbol = 'EURUSD';
  const decimals = () => market.find((m) => m.symbol === symbol)?.decimals ?? 5;
  const price = (s, v) => (v === null ? '—' : num(v, market.find((m) => m.symbol === s)?.decimals ?? 5));

  const logs = {
    trades: () => table([['Fermée le', (t) => time(t.closedAt)], ['Marché', (t) => html`<b>${t.symbol}</b>`], ['Sens', (t) => side(t.side)], ['Lots', (t) => num(t.lots, 2)], ['Entrée', (t) => price(t.symbol, t.openPrice)], ['Sortie', (t) => price(t.symbol, t.closePrice)], ['Raison', (t) => word('close', t.closeReason)], ['Résultat', (t) => (t.pnl === null ? '—' : html`<b class="${t.pnl < 0 ? 'neg' : ''}">${signed(t.pnl)}</b>`)]], data.h.trades, 'Vos positions fermées apparaîtront ici.'),
    orders: () => table([['Date', (o) => time(o.createdAt)], ['Marché', (o) => html`<b>${o.symbol}</b>`], ['Sens', (o) => side(o.side)], ['Lots', (o) => num(o.lots, 2)], ['Prix', (o) => price(o.symbol, o.price)], ['État', (o) => (o.status.toLowerCase() === 'filled' ? 'Exécuté' : o.status)]], data.h.orders, 'Aucun ordre.'),
    events: () => table([['Date', (e) => time(e.at)], ['Événement', (e) => html`<b>${word('event', e.kind)}</b>`], ['Détail', (e) => Object.entries(e.data).map(([key, v]) => `${key} : ${typeof v === 'number' ? num(v, v % 1 ? 2 : 0) : word('reason', v)}`).join(', ')]], data.h.events, 'Aucun événement.'),
  };
  let tab = 'trades';
  const drawLog = () => put($('log'), logs[tab]());
  all('[data-tab]').forEach((b) =>
    b.addEventListener('click', () => {
      tab = b.dataset.tab;
      all('[data-tab]').forEach((x) => x.setAttribute('aria-pressed', x === b));
      drawLog();
    }),
  );

  function drawOpen() {
    put($('open'), table([['Marché', (p) => html`<b>${p.symbol}</b>`], ['Sens', (p) => side(p.side)], ['Lots', (p) => num(p.lots, 2)], ['Entrée', (p) => price(p.symbol, p.openPrice)], ['Stop / objectif', (p) => `${price(p.symbol, p.stopLoss)} / ${price(p.symbol, p.takeProfit)}`], ['Résultat', (p) => html`<b data-pnl="${p.id}"></b>`], ['', (p) => (data.account.platform === 'simulateur' && data.account.status === 'active' ? html`<button class="btn s o" type="button" data-close="${p.id}">Fermer</button>` : '')]], data.positions, 'Aucune position ouverte.'));
  }
  function draw() {
    const { account: a, metrics: m } = data;
    put($('kpi'), kpi([['Valeur du compte', usd(m.equity)], ['Solde simulé', usd(m.balance)], ['Gain', signed(m.gain), m.gain < 0], ['Limite de valeur', usd(Math.max(m.dailyLossLimit, m.totalLossLimit))]]));
    put($('meters'), [
      a.target !== null && meter('Objectif de gain', m.gain, a.target, `${usd(Math.max(0, m.gain))} sur ${usd(a.target)}`),
      meter('Perte du jour utilisée', m.dailyLossUsed, m.dailyLossAllowed, `limite à ${usd(m.dailyLossLimit)}`, true),
      meter('Perte totale utilisée', m.totalLossUsed, m.totalLossAllowed, `limite à ${usd(m.totalLossLimit)}`, true),
      a.minTradingDays > 0 && meter('Jours de trading', m.tradedDays, a.minTradingDays, `${m.tradedDays} sur ${a.minTradingDays}`),
      a.rules.bestDayBps && meter('Meilleur jour', m.bestDayShareBps ?? 0, 10_000, `${m.bestDayShareBps === null ? '' : `${pc(m.bestDayShareBps)}, `}maximum ${pc(a.rules.bestDayBps)}`),
      a.kind === 'rewarded' && meter('Total versé', a.paidOut, a.payoutCap, `${usd(a.paidOut)} sur ${usd(a.payoutCap)}`),
      a.kind === 'rewarded' && html`<a class="btn s o" href="#/versements">Demander un versement</a>`,
    ]);
    for (const p of data.positions) {
      const cell = document.querySelector(`[data-pnl="${p.id}"]`);
      if (cell) (cell.textContent = p.pnl === null ? 'Voir la plateforme' : signed(p.pnl)), (cell.className = p.pnl < 0 ? 'neg' : '');
    }
  }
  function drawHistory() {
    drawLog();
    put($('cal'), calendar(data.h.days));
    let balance = data.account.simulatedSize;
    const points = [balance, ...[...data.h.trades].reverse().map((t) => (balance += t.pnl ?? 0))];
    curve($('curve'), data.account.platform === 'simulateur' ? points : [data.account.simulatedSize, ...data.h.days.map((x) => x.start + x.pnl)], { target: data.account.target === null ? null : data.account.simulatedSize + data.account.target, floor: data.metrics.totalLossLimit, size: data.account.simulatedSize });
  }
  function drawMarket() {
    const m = market.find((x) => x.symbol === symbol);
    if (!m || !$('ch')) return;
    $('px').textContent = num(m.bid, m.decimals);
    const live = bars.at(-1);
    if (live) (live[4] = m.bid), (live[2] = Math.max(live[2], m.bid)), (live[3] = Math.min(live[3], m.bid));
    candles($('ch'), bars, m.decimals, data.positions.filter((p) => p.symbol === symbol).map((p) => [p.openPrice, `${side(p.side)} ${num(p.lots, 2)}`]));
  }

  const mine = visit;
  async function refresh() {
    const before = data;
    const next = await get(`/v1/accounts/${id}`).catch(() => null);
    if (!next || mine !== visit) return;
    data = { ...next, h: before.h };
    const ids = (x) => x.positions.map((p) => `${p.id}${p.stopLoss}${p.takeProfit}`).join();
    if (next.account.status !== before.account.status) return render();
    if (ids(next) !== ids(before)) {
      data.h = await get(`/v1/accounts/${id}/history`);
      drawOpen();
      drawHistory();
    }
    put($('end'), endBox(data));
    if ($('synced')) $('synced').textContent = time(data.account.syncedAt);
    draw();
    drawMarket();
  }
  const loadMarket = async () => {
    market = (await get('/v1/market')).instruments;
  };
  const loadBars = async () => {
    bars = (await get(`/v1/market/candles?symbol=${symbol}&step=5&count=90`)).candles;
  };
  drawOpen();
  draw();
  drawHistory();
  if (data.account.status !== 'active') return;
  if (data.account.platform !== 'simulateur') return every(10_000, refresh);

  const buttons = () => put($('mk'), market.map((m) => html`<button type="button" data-m="${m.symbol}" aria-pressed="${m.symbol === symbol}">${m.name}</button>`));
  void (async () => {
    await Promise.all([loadMarket(), loadBars()]);
    if (mine !== visit) return;
    buttons();
    drawOpen();
    draw();
    drawMarket();
    every(2000, () => void Promise.all([loadMarket(), refresh()]).catch(() => undefined));
    every(5000, () => void loadBars().then(drawMarket, () => undefined));
  })().catch((e) => fail($('flash'), e));
  $('mk').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-m]');
    if (!b) return;
    symbol = b.dataset.m;
    buttons();
    document.querySelector(`[data-m="${symbol}"]`).focus();
    await loadBars().catch(() => undefined);
    drawMarket();
  });
  onSubmit($('ord'), async (b, value) => {
    const n = (v) => (v ? Number(v) : undefined);
    const { position } = await post(`/v1/accounts/${id}/positions`, { symbol, side: value === 'sell' ? 'sell' : 'buy', lots: Number(b.lots), stopLoss: n(b.stopLoss), takeProfit: n(b.takeProfit) });
    await refresh();
    return `${side(position.side)} de ${num(position.lots, 2)} lot à ${num(position.openPrice, decimals())}.`;
  });
  $('open').addEventListener('click', (e) => {
    const b = e.target.closest('[data-close]');
    if (b) act(b, async () => (await post(`/v1/accounts/${id}/positions/${b.dataset.close}/close`), await refresh()));
  });
}

/* ---------- Menu, session et navigation ---------- */
const menu = [['', 'Mes comptes'], ['essai', 'Essai gratuit'], ['acheter', 'Nouveau challenge'], ['versements', 'Versements'], ['commandes', 'Commandes et factures'], ['concours', 'Concours'], ['avantages', 'Parrainage et VIP'], ['support', 'Support'], ['notifications', 'Notifications'], ['profil', 'Profil et sécurité']];
function drawMenu(page) {
  const current = { compte: '', commande: 'commandes', paiement: 'commandes', facture: 'commandes' }[page] ?? page;
  put($('nav'), html`${menu.map(([key, label]) => html`<a href="#/${key}" ${key === current ? html`aria-current="page"` : ''}>${label}${key === 'notifications' ? html`<span class="count" id="unread"></span>` : ''}</a>`)}<hr>${me.role === 'trader' ? '' : html`<a href="admin.html">Administration</a>`}<button type="button" id="logout">Se déconnecter</button>`);
  $('logout').addEventListener('click', (e) => act(e.currentTarget, async () => (await post('/v1/auth/logout'), leave())));
  void get('/v1/notifications').then(({ unread }) => $('unread') && put($('unread'), unread || ''), () => undefined);
}
const NEXT = 'apres-connexion';
async function enter() {
  me = null;
  const next = sessionStorage.getItem(NEXT);
  sessionStorage.removeItem(NEXT);
  if (location.hash === (next ?? '#/')) return render();
  location.hash = next ?? '#/';
}
function leave() {
  me = null;
  go('/connexion');
}
async function session() {
  if (me) return true;
  try {
    me = { ...(await get('/v1/auth/me')).user, ...(await get('/v1/profile')).profile };
    return true;
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return false;
    throw e;
  }
}

async function render() {
  const [name = '', arg] = location.hash.replace(/^#\/?/, '').split('?')[0].split('/');
  const run = ++visit;
  timers.forEach(clearInterval);
  timers = [];
  $('side').classList.remove('open');
  $('burger').setAttribute('aria-expanded', 'false');
  try {
    const open = Object.hasOwn(publicPages, name) ? publicPages[name] : null;
    if (!open && !(await session())) {
      if (name) sessionStorage.setItem(NEXT, location.hash);
      // Un nouveau visiteur venu du site pour un essai ou un achat commence par l'inscription.
      return go(['essai', 'acheter', 'concours'].includes(name) ? '/inscription' : '/connexion');
    }
    const page = open ?? (Object.hasOwn(pages, name) ? pages[name] : null);
    if (!page) return go('/');
    const data = (await page.load?.(arg)) ?? {};
    if (run !== visit) return;
    $('app').classList.toggle('alone', Boolean(open));
    if (!open) drawMenu(name);
    document.title = `${page.title}, Trade Capital`;
    const focus = main.dataset.page !== location.hash;
    main.dataset.page = location.hash;
    put(main, page.view(data));
    if (focus) {
      scrollTo(0, 0);
      main.focus({ preventScroll: true });
    }
    await page.bind?.(arg, data);
  } catch (e) {
    if (run !== visit) return;
    if (e instanceof ApiError && e.status === 401) return leave();
    if (!(e instanceof ApiError)) console.error(e);
    put(main, html`<h1>${e.status === 404 ? 'Page introuvable' : 'Impossible d’afficher cette page'}</h1><p class="soft">${e instanceof ApiError ? e.message : 'Une erreur est survenue.'}</p><div class="row"><button class="btn s" type="button" id="again">Réessayer</button><a class="btn s o" href="#/">Mes comptes</a></div>`);
    $('again').addEventListener('click', render);
  }
}
main.addEventListener('click', (e) => {
  const b = e.target.closest('[data-resend]');
  if (b) act(b, async () => (await post('/v1/auth/verify-email/resend'), say(b.closest('.panel').querySelector('.msg'), 'Lien envoyé. Regardez aussi vos courriers indésirables.')));
});
$('burger').addEventListener('click', () => $('burger').setAttribute('aria-expanded', $('side').classList.toggle('open')));

if (API === null) put(main, html`<h1>Mon espace</h1><p class="soft">Cette page a besoin du serveur de Trade Capital, qui n'est pas en ligne ici. Vous pouvez essayer la version locale du site.</p><div><a class="btn" href="index.html#essai">Ouvrir l'essai du site</a></div>`);
else {
  $('test').hidden = !window.TC_ENV.test;
  $('test').textContent = 'Version de test : comptes simulés, paiements fictifs.';
  addEventListener('hashchange', render);
  void render();
  void post('/v1/visits', { page: 'espace' }).catch(() => undefined);
}
