// Tous les e-mails transactionnels. Aucun ne contient de mot de passe ni de conseil de trading.

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const usd = (cents: number) => `${(cents / 100).toLocaleString('fr-FR', { minimumFractionDigits: cents % 100 ? 2 : 0 })} $`;
export const eur = (cents: number) => `${(cents / 100).toLocaleString('fr-FR', { minimumFractionDigits: cents % 100 ? 2 : 0 })} €`;

interface Mail {
  subject: string;
  lines: string[];
  action?: [label: string, path: string];
}

export const templates = {
  welcome: (d: { name: string }): Mail => ({ subject: 'Votre compte Trade Capital est créé', lines: [`Bonjour ${d.name},`, 'Votre inscription est confirmée. Vérifiez votre adresse avec le lien envoyé dans un autre e-mail, puis lancez votre essai gratuit.'], action: ['Ouvrir mon espace', '/espace.html'] }),
  verify_email: (d: { token: string }): Mail => ({ subject: 'Vérifiez votre adresse e-mail', lines: ['Cliquez sur le bouton pour vérifier votre adresse. Le lien fonctionne pendant 24 heures et une seule fois.', "Si vous n'avez pas créé de compte, ignorez ce message."], action: ['Vérifier mon adresse', `/espace.html#/verifier/${d.token}`] }),
  reset_password: (d: { token: string }): Mail => ({ subject: 'Choisissez un nouveau mot de passe', lines: ['Vous avez demandé un nouveau mot de passe. Le lien fonctionne pendant 1 heure et une seule fois.', "Si ce n'est pas vous, ignorez ce message : votre mot de passe ne change pas."], action: ['Choisir un mot de passe', `/espace.html#/nouveau-mot-de-passe/${d.token}`] }),
  password_changed: (): Mail => ({ subject: 'Votre mot de passe a changé', lines: ['Le mot de passe de votre compte vient de changer et vos autres sessions sont fermées.', "Si ce n'est pas vous, demandez tout de suite un nouveau mot de passe."], action: ['Mot de passe oublié', '/espace.html#/mot-de-passe-oublie'] }),
  change_email: (d: { token: string }): Mail => ({ subject: 'Confirmez votre nouvelle adresse', lines: ['Vous avez demandé à utiliser cette adresse pour votre compte. Le lien fonctionne pendant 1 heure et une seule fois.', "Si ce n'est pas vous, ignorez ce message : rien ne change."], action: ['Confirmer cette adresse', `/espace.html#/nouvelle-adresse/${d.token}`] }),
  email_change_asked: (): Mail => ({ subject: "Changement d'adresse demandé", lines: ["Une nouvelle adresse e-mail a été demandée pour votre compte. Elle remplacera celle-ci après sa confirmation.", "Si ce n'est pas vous, changez tout de suite votre mot de passe : la demande sera annulée."], action: ['Ouvrir mon profil', '/espace.html#/profil'] }),
  email_changed: (): Mail => ({ subject: 'Votre adresse e-mail a changé', lines: ["Votre compte utilise maintenant une autre adresse. Celle-ci ne permet plus de se connecter.", "Si ce n'est pas vous, écrivez-nous sans attendre."] }),
  payout_method_changed: (): Mail => ({ subject: 'Votre moyen de versement a changé', lines: ['Vos prochains versements iront à la nouvelle adresse enregistrée dans votre espace.', "Si ce n'est pas vous, changez tout de suite votre mot de passe et écrivez au support."], action: ['Voir mes versements', '/espace.html#/versements'] }),
  account_deleted: (d: { kept: boolean }): Mail => ({ subject: 'Votre compte est supprimé', lines: ['Votre compte Trade Capital est supprimé, avec vos données personnelles.', ...(d.kept ? ['Vos factures sont gardées pendant la durée imposée par la loi.'] : [])] }),
  order_confirmed: (d: { label: string; amountCents: number; invoice: string; test: boolean }): Mail => ({ subject: `${d.test ? '[TEST] ' : ''}Commande confirmée`, lines: [`Votre commande est payée : ${d.label}, ${eur(d.amountCents)}.`, `Document : ${d.invoice}.`, ...(d.test ? ["Paiement de test : aucun argent n'a été débité."] : []), 'Vous disposez de 14 jours pour changer d’avis. Les conditions sont dans votre espace.'], action: ['Voir ma commande', '/espace.html#/commandes'] }),
  account_ready: (d: { label: string; platform: string; login: string; id: string }): Mail => ({ subject: 'Votre compte simulé est prêt', lines: [`${d.label}.`, `Plateforme : ${d.platform}. Numéro de compte : ${d.login}.`, 'Les fonds sont fictifs. Lisez vos limites avant la première position.'], action: ['Ouvrir mon compte', `/espace.html#/compte/${d.id}`] }),
  account_waiting: (d: { label: string; reason: string; id: string }): Mail => ({ subject: 'Votre compte simulé est en attente', lines: [`${d.label}.`, d.reason], action: ['Voir mon compte', `/espace.html#/compte/${d.id}`] }),
  stage_passed: (d: { label: string; next: string; id: string }): Mail => ({ subject: 'Étape réussie', lines: [`Vous avez atteint l'objectif en respectant les règles : ${d.label}.`, d.next], action: ['Voir mon compte', `/espace.html#/compte/${d.id}`] }),
  account_failed: (d: { label: string; rule: string; id: string }): Mail => ({ subject: 'Limite de perte dépassée', lines: [`${d.label}.`, `Règle dépassée : ${d.rule}. Les positions sont fermées et le compte est arrêté.`, 'Le détail, avec l’heure et les montants, est dans votre espace.'], action: ['Voir le détail', `/espace.html#/compte/${d.id}`] }),
  account_closed: (d: { label: string; reason: string; id: string }): Mail => ({ subject: 'Compte simulé terminé', lines: [`${d.label}.`, d.reason], action: ['Voir mon compte', `/espace.html#/compte/${d.id}`] }),
  inactivity: (d: { label: string; days: number; id: string }): Mail => ({ subject: 'Votre compte simulé est inactif', lines: [`${d.label}.`, `Sans nouvelle position, il sera fermé dans ${d.days} jours, comme prévu par les règles.`], action: ['Ouvrir mon compte', `/espace.html#/compte/${d.id}`] }),
  payout_requested: (d: { amountCents: number }): Mail => ({ subject: 'Demande de versement reçue', lines: [`Nous avons reçu votre demande de ${usd(d.amountCents)}. Nous contrôlons le compte, puis nous vous répondons.`], action: ['Suivre ma demande', '/espace.html#/versements'] }),
  payout_reviewed: (d: { amountCents: number; result: string }): Mail => ({ subject: `Versement : ${d.result}`, lines: [`Votre demande de ${usd(d.amountCents)} : ${d.result}.`], action: ['Voir le détail', '/espace.html#/versements'] }),
  refund_request: (d: { order: string; at: string; amountCents: number }): Mail => ({ subject: 'Rétractation reçue', lines: [`Nous avons reçu votre rétractation pour la commande ${d.order}, le ${d.at}.`, `Montant prévu : ${eur(d.amountCents)}. Le remboursement arrive au plus tard sous 14 jours, par le même moyen de paiement.`], action: ['Voir mes commandes', '/espace.html#/commandes'] }),
  refund: (d: { amountCents: number; result: string; test: boolean }): Mail => ({ subject: `${d.test ? '[TEST] ' : ''}Remboursement : ${d.result}`, lines: [`Remboursement de ${eur(d.amountCents)} : ${d.result}.`], action: ['Voir mes commandes', '/espace.html#/commandes'] }),
  identity: (d: { verified: boolean }): Mail => ({ subject: d.verified ? 'Identité vérifiée' : 'Identité à revoir', lines: [d.verified ? 'Votre identité est vérifiée.' : 'Nous n’avons pas pu vérifier votre identité. Écrivez au support pour connaître la suite.'], action: ['Ouvrir mon espace', '/espace.html'] }),
  support_reply: (d: { subject: string; id: string }): Mail => ({ subject: `Réponse du support : ${d.subject}`, lines: ['Le support a répondu à votre message.'], action: ['Lire la réponse', `/espace.html#/support/${d.id}`] }),
  admin_alert: (d: { message: string }): Mail => ({ subject: 'Alerte de la plateforme', lines: [d.message], action: ["Ouvrir l'administration", '/admin.html'] }),
};
export type Template = keyof typeof templates;

export function render<T extends Template>(name: T, data: Parameters<(typeof templates)[T]>[0], publicUrl: string) {
  const m = (templates[name] as (d: unknown) => Mail)(data);
  const link = m.action && publicUrl + m.action[1];
  const footer = 'Trade Capital. Comptes simulés, fonds fictifs. Vous pouvez perdre la totalité du prix payé.';
  const text = [...m.lines, ...(m.action ? [`${m.action[0]} : ${link}`] : []), footer].join('\n\n');
  const html = `<!DOCTYPE html><html lang="fr"><body style="margin:0;background:#030405;padding:32px 16px;font-family:Poppins,Arial,sans-serif;color:#fff"><div style="max-width:520px;margin:auto;background:#0f1114;border:1px solid #2a2e34;border-radius:18px;padding:32px"><p style="font-weight:600;font-size:18px;margin:0 0 24px">Trade Capital</p>${m.lines.map((l) => `<p style="font-size:16px;line-height:1.5">${esc(l)}</p>`).join('')}${m.action ? `<p style="margin:28px 0"><a href="${esc(link!)}" style="background:#fff;color:#030405;padding:14px 22px;border-radius:12px;text-decoration:none;font-weight:600">${esc(m.action[0])}</a></p>` : ''}<p style="font-size:13px;color:#a9afb8">${footer}</p></div></body></html>`;
  return { subject: m.subject, text, html };
}
