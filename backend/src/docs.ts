import { z } from 'zod';
import { accountBodies } from './modules/accounts.js';
import { adminBodies as A } from './modules/admin.js';
import { authBodies } from './modules/auth.js';
import { memberBodies as M } from './modules/member.js';
import { privacyBodies as P } from './modules/privacy.js';
import { orderBodies as O } from './modules/orders.js';
import { siteBodies } from './modules/site.js';

type Access = 'public' | 'connecté' | 'support et admin' | 'admin' | 'signature';
type Doc = [summary: string, access: Access, body?: z.ZodType];
const C: Access = 'connecté', S: Access = 'support et admin', D: Access = 'admin';

/** Une ligne par route. Un test échoue si une route manque ici, ou si une ligne n'a plus de route. */
export const docs: Record<string, Doc> = {
  'GET /health/live': ["Le serveur répond", 'public'],
  'GET /health/ready': ['La base de données répond', 'public'],
  'GET /health/worker': ['Les tâches de fond tournent', 'public'],
  'GET /v1/openapi.json': ['Cette documentation, au format OpenAPI 3.1', 'public'],
  'POST /v1/visits': ['Compte une page vue, sans cookie ni donnée personnelle', 'public', siteBodies.visitBody],
  'POST /v1/auth/register': ['Crée un compte et ouvre une session', 'public', authBodies.registerBody],
  'POST /v1/auth/login': ['Ouvre une session. Champ code si la double authentification est active', 'public', authBodies.loginBody],
  'POST /v1/auth/logout': ['Ferme la session', C],
  'POST /v1/auth/logout-all': ['Ferme toutes les sessions', C],
  'GET /v1/auth/me': ['Personne connectée', C],
  'POST /v1/auth/password': ['Change le mot de passe', C, authBodies.passwordBody],
  'POST /v1/auth/verify-email': ["Vérifie l'adresse avec le jeton reçu", 'public', authBodies.tokenBody],
  'POST /v1/auth/verify-email/resend': ["Renvoie l'e-mail de vérification", C],
  'POST /v1/auth/password/forgot': ['Demande un lien. Même réponse si le compte n’existe pas', 'public', authBodies.forgotBody],
  'POST /v1/auth/password/reset': ['Choisit un nouveau mot de passe avec le jeton reçu', 'public', authBodies.resetBody],
  'POST /v1/auth/2fa/setup': ['Prépare la double authentification', C],
  'POST /v1/auth/2fa/enable': ['Active la double authentification avec un premier code', C, authBodies.codeBody],
  'POST /v1/auth/2fa/backup-codes': ['Donne dix nouveaux codes de secours', C, P.confirmBody],
  'POST /v1/auth/change-email': ['Confirme la nouvelle adresse avec le jeton reçu', 'public', P.tokenBody],
  'POST /v1/profile/email': ['Demande un changement d’adresse e-mail', C, P.emailBody],
  'GET /v1/profile/payout-method': ['Moyen de versement, en partie caché', C],
  'POST /v1/profile/payout-method': ['Change le moyen de versement', C, P.methodBody],
  'POST /v1/profile/export': ['Copie de toutes ses données', C, P.confirmBody],
  'POST /v1/profile/delete': ['Supprime son compte et ses données personnelles', C, P.deleteBody],
  'GET /v1/profile': ['Profil', C],
  'PATCH /v1/profile': ['Modifie le profil', C, M.profileBody],
  'POST /v1/profile/block-purchases': ['Bloque ses propres achats. Ne peut pas être raccourci', C, M.blockBody],
  'GET /v1/catalog': ['Offres, prix et règles', 'public'],
  'GET /v1/market': ['Prix du marché fictif', 'public'],
  'GET /v1/market/candles': ['Graphique du marché fictif. Paramètres : symbol, step, count', 'public'],
  'POST /v1/accounts': ['Lance un essai gratuit et remplace celui en cours', C, accountBodies.createBody],
  'GET /v1/accounts': ['Ses comptes simulés', C],
  'GET /v1/accounts/:id': ['Compte, mesures et positions ouvertes, après contrôle des règles', C],
  'GET /v1/accounts/:id/history': ['Jours tradés, positions fermées, ordres et événements', C],
  'POST /v1/accounts/:id/positions': ['Ouvre une position fictive (simulateur interne)', C, accountBodies.orderBody],
  'POST /v1/accounts/:id/positions/:positionId/close': ['Ferme une position fictive', C],
  'PATCH /v1/accounts/:id/positions/:positionId': ['Change le stop et l’objectif', C, accountBodies.levelsBody],
  'POST /v1/orders': ['Crée un brouillon de commande', C, O.createBody],
  'GET /v1/orders': ['Ses commandes, factures et remboursements', C],
  'GET /v1/orders/:id': ['Une commande', C],
  'POST /v1/orders/:id/quote': ['Prix avec une réduction', C, O.quoteBody],
  'POST /v1/orders/:id/checkout': ['Donne l’adresse de la page de paiement (test seulement)', C, O.checkoutBody],
  'POST /v1/orders/:id/cancel': ['Annule une commande non payée', C],
  'POST /v1/orders/:id/withdraw': ['Se rétracte dans les 14 jours', C],
  'GET /v1/invoices/:id': ['Une facture ou un avoir', C],
  'POST /v1/webhooks/:provider': ['Notification du prestataire de paiement', 'signature'],
  'GET /v1/sandbox/pay/:id': ['Fausse page de paiement. Absente si PAYMENT_PROVIDER n’est pas sandbox', 'public'],
  'POST /v1/sandbox/pay/:id': ['Résultat choisi sur la fausse page', 'public'],
  'GET /v1/notifications': ['Notifications', C],
  'POST /v1/notifications/read': ['Marque tout comme lu', C],
  'GET /v1/payouts': ['Demandes de versement et montants possibles', C],
  'POST /v1/payouts': ['Demande un versement', C, M.payoutBody],
  'GET /v1/advantages': ['Code de parrainage, bons et statut VIP', C],
  'GET /v1/contests': ['Concours', 'public'],
  'GET /v1/contests/:id/ranking': ['Classement, avec les pseudos', 'public'],
  'POST /v1/contests/:id/join': ['Participe à un concours', C, M.joinBody],
  'GET /v1/tickets': ['Ses conversations avec le support', C],
  'POST /v1/tickets': ['Écrit au support', C, M.ticketBody],
  'GET /v1/tickets/:id': ['Une conversation', C],
  'POST /v1/tickets/:id/messages': ['Répond', C, M.replyBody],
  'GET /v1/admin/stats': ['Statistiques', S],
  'GET /v1/admin/lists/:name': ['Listes : clients, commandes, comptes, positions, violations, etc.', S],
  'GET /v1/admin/export/:name': ['Même liste en CSV', D],
  'GET /v1/admin/users': ['Clients', S],
  'GET /v1/admin/users/:id': ['Fiche client', S],
  'PATCH /v1/admin/users/:id/role': ['Change un rôle', D, A.roleBody],
  'PATCH /v1/admin/users/:id/status': ['Suspend ou réactive', D, A.statusBody],
  'POST /v1/admin/users/:id/identity': ['Note le résultat du contrôle d’identité', S, A.identityBody],
  'POST /v1/admin/users/:id/vouchers': ['Donne un bon', D, A.voucherBody],
  'GET /v1/admin/accounts': ['Comptes simulés', S],
  'GET /v1/admin/accounts/:id': ['Détail d’un compte', S],
  'POST /v1/admin/accounts/:id/validate': ['Valide l’ouverture d’un compte récompensé', D],
  'POST /v1/admin/accounts/:id/link': ['Relie un compte de démonstration TradeLocker', D, A.linkBody],
  'POST /v1/admin/accounts/:id/close': ['Ferme un compte', D, A.closeBody],
  'GET /v1/admin/payouts/:id': ['Destination d’un versement. Chaque lecture est journalisée', D],
  'POST /v1/admin/payouts/:id/review': ['Accepte, refuse ou marque payé un versement. Ne lance aucun virement', D, A.payoutBody],
  'POST /v1/admin/orders/:id/refund': ['Ouvre un remboursement', D, A.refundBody],
  'POST /v1/admin/refunds/:id/review': ['Accepte, refuse, ou confirme un remboursement fait à la main', D, A.refundReviewBody],
  'POST /v1/admin/contests': ['Crée un concours', D, A.contestBody],
  'POST /v1/admin/contests/:id/award': ['Remet les lots', D],
  'GET /v1/admin/tickets/:id': ['Conversation d’un client', S],
  'POST /v1/admin/tickets/:id/messages': ['Répond à un client', S, A.replyBody],
  'POST /v1/admin/tickets/:id/close': ['Ferme une conversation', S],
  'GET /v1/admin/agents': ['Agents, permissions et budgets', D],
  'PATCH /v1/admin/agents/:key': ['Active un agent ou change son budget', D, A.agentBody],
  'POST /v1/admin/agents/stop': ['Arrêt d’urgence de tous les agents', D, A.stopBody],
  'POST /v1/admin/agent-actions/:id/review': ['Accepte ou refuse une action proposée', D, A.reviewBody],
  'GET /v1/admin/jobs': ['État des tâches de fond', D],
  'POST /v1/admin/alerts/:id/resolve': ['Ferme une alerte', D],
  'GET /v1/admin/audit-logs': ['Journal d’audit', D],
};

export function openapi(serverUrl: string) {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const [route, [summary, access, body]] of Object.entries(docs)) {
    const [method, url] = route.split(' ') as [string, string];
    const params = [...url.matchAll(/:(\w+)/g)].map((m) => m[1]!);
    (paths[url.replace(/:(\w+)/g, '{$1}')] ??= {})[method.toLowerCase()] = {
      summary,
      'x-acces': access,
      ...(access !== 'public' && access !== 'signature' && { security: [{ session: [] }] }),
      ...(params.length && { parameters: params.map((name) => ({ name, in: 'path', required: true, schema: { type: 'string' } })) }),
      ...(body && { requestBody: { required: true, content: { 'application/json': { schema: z.toJSONSchema(body, { io: 'input', unrepresentable: 'any' }) } } } }),
      responses: { '2XX': { description: 'Réussi' }, default: { description: 'Erreur', content: { 'application/json': { schema: { $ref: '#/components/schemas/Erreur' } } } } },
    };
  }
  return {
    openapi: '3.1.0',
    info: { title: 'API Trade Capital', version: '1', description: 'Comptes simulés uniquement. Aucun paiement réel. Une requête qui modifie des données doit venir d’une origine autorisée (CORS_ORIGINS).' },
    servers: [{ url: serverUrl }],
    components: {
      securitySchemes: { session: { type: 'apiKey', in: 'cookie', name: '__Host-tc_session' } },
      schemas: { Erreur: { type: 'object', properties: { error: { type: 'object', properties: { code: { type: 'string' }, message: { type: 'string' } } } } } },
    },
    paths,
  };
}
