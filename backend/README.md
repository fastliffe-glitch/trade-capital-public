# Backend de Trade Capital

API de la Phase 1 : comptes utilisateurs, sessions, rôles, essais simulés, brouillons de commande et journal.

**Ce qui n'est pas opérationnel :** aucun paiement, aucune plateforme de trading, aucun e-mail envoyé, aucune identité vérifiée. Le site `site/` n'appelle pas encore cette API. Elle n'est installée sur aucun serveur public.

## Architecture

| Besoin | Choix | Raison |
| --- | --- | --- |
| Serveur | Node.js 22 et Fastify, en TypeScript | Léger, une seule application à héberger |
| Base | PostgreSQL 16 | Gratuite, solide, disponible chez tous les hébergeurs |
| Requêtes et migrations | Drizzle ORM | Requêtes paramétrées, migrations en SQL lisible |
| Validation | Zod | Tout champ inconnu ou invalide est refusé |
| Mots de passe | Argon2id | Réglages conseillés par l'OWASP |
| Tests | Vitest, sur une vraie base PostgreSQL | Aucun mock de la base |

```
backend/
  migrations/        fichiers SQL, à ne jamais modifier une fois appliqués
  src/config.ts      lecture et contrôle des variables
  src/app.ts         assemblage de l'API et protections
  src/server.ts      démarrage et arrêt propre
  src/db/            tables et connexion
  src/security/      mots de passe, sessions, droits
  src/modules/       routes : auth, catalog, accounts, orders, admin
  src/catalog-sync.ts  copie des règles et prix de site/config.js
  src/audit.ts       journal
  src/cli/           commandes
  test/              tests
```

## Installer et démarrer

Il faut Node.js 22 et PostgreSQL 16. Docker est le moyen le plus simple d'avoir la base.

```
cd backend
npm ci
cp .env.example .env
```

Dans `.env`, remplacez `changer_ce_mot_de_passe` aux trois endroits par un mot de passe à vous, fait de lettres et de chiffres. Puis :

```
docker compose up -d --wait
docker compose exec db createdb -U trade_capital trade_capital_test
npm run db:migrate
npm run catalog:sync
npm run dev
```

L'API répond sur http://localhost:3000/health/ready. Depuis le site local, utilisez `localhost` et non `127.0.0.1`, sinon le navigateur n'envoie pas le cookie.

### Premier administrateur

La personne s'inscrit par l'API, puis :

```
npm run user:role -- adresse@exemple.fr admin
```

### Commandes

| Commande | Effet |
| --- | --- |
| `npm run dev` | Lance l'API et la relance à chaque changement |
| `npm run build` puis `npm start` | Construit puis lance la version compilée |
| `npm run db:migrate` | Applique les migrations manquantes |
| `npm run db:generate -- --name nom` | Prépare une migration après un changement de `src/db/schema.ts` |
| `npm run catalog:sync` | Copie les règles et prix de `site/config.js`. À relancer après chaque changement |
| `npm run user:role -- adresse rôle` | Change un rôle et ferme les sessions de la personne |
| `npm run typecheck` | Contrôle les types |
| `npm test` | Lance les tests. **Vide la base `TEST_DATABASE_URL`**, dont le nom doit finir par `_test` |

## Variables

Toutes sont expliquées dans `.env.example`. `DATABASE_URL` et `CORS_ORIGINS` sont obligatoires. `TEST_DATABASE_URL` et `DEV_DB_PASSWORD` servent seulement sur votre machine.

## Routes

Les corps sont en JSON. La session est dans un cookie : depuis un navigateur, ajoutez `credentials: 'include'`.

| Route | Accès | Rôle |
| --- | --- | --- |
| `GET /health/live`, `GET /health/ready` | Public | État du serveur, puis de la base |
| `GET /v1/catalog` | Public | Formules, tailles, prix. Un prix `null` veut dire « Bientôt » |
| `POST /v1/auth/register` | Public | `email`, `password`, `displayName`, `ageConfirmed: true` |
| `POST /v1/auth/login` | Public | `email`, `password` |
| `GET /v1/auth/me` | Connecté | Utilisateur en cours |
| `POST /v1/auth/logout`, `POST /v1/auth/logout-all` | Connecté | Ferme cette session, ou toutes |
| `POST /v1/auth/password` | Connecté | `currentPassword`, `newPassword` |
| `POST /v1/accounts` | Connecté | `formula` (`deux`, `une`, `direct`) et `size`. Crée un essai et remplace celui en cours |
| `GET /v1/accounts`, `GET /v1/accounts/:id` | Connecté | Ses propres comptes |
| `POST /v1/orders` | Connecté | `offer`, par exemple `deux-50000` ou `bienvenue-50000`. Crée un brouillon, sans paiement |
| `GET /v1/orders`, `POST /v1/orders/:id/cancel` | Connecté | Ses propres commandes |
| `GET /v1/admin/users`, `GET /v1/admin/accounts` | admin, support | Listes avec `limit`, `offset` |
| `PATCH /v1/admin/users/:id/role` | admin | `role` |
| `PATCH /v1/admin/users/:id/status` | admin | `status` : `active` ou `suspended` |
| `GET /v1/admin/audit-logs` | admin | `limit`, `before`, `action` |

Une erreur a toujours la forme `{ "error": { "code", "message", "details", "requestId" } }`.

## Base de données

| Table | Contenu |
| --- | --- |
| `roles` | `trader`, `support`, `admin` |
| `users` | Utilisateurs, un rôle chacun |
| `sessions` | Empreinte du jeton, durée, révocation |
| `account_rules` | Règles par formule, avec une version |
| `offers` | Tailles et prix, y compris l'offre de bienvenue |
| `simulated_accounts` | Comptes simulés, liés à un utilisateur et à une version des règles |
| `orders` | Commandes d'achat, avec le prix copié |
| `audit_logs` | Journal des actions |

- `offers` s'ajoute aux tables demandées, pour que le prix vienne toujours du serveur.
- Les montants sont en centimes et les pourcentages en points de base (100 = 1 %), sans nombre à virgule.
- Un changement de règle ou de prix crée une nouvelle version. Les comptes et commandes existants gardent la leur.
- La base refuse elle-même deux essais actifs, deux offres de bienvenue en cours pour un même compte utilisateur, un challenge sans commande et une commande payée sans référence de paiement.

## Sécurité

- **Sessions.** Jeton aléatoire de 256 bits dans un cookie `HttpOnly`, `SameSite=Lax`, et `Secure` avec préfixe `__Host-` en production. La base garde seulement son empreinte. Durée : 7 jours, 8 heures pour admin et support, arrêt après 24 heures sans activité.
- **Droits.** Vérifiés à chaque demande dans la base. Changer un rôle ou suspendre une personne ferme ses sessions.
- **Demandes venues d'un autre site.** CORS limité à `CORS_ORIGINS`, et contrôle de l'en-tête `Origin` sur toute modification.
- **Limites.** 120 demandes par minute et par IP. Connexion : 5 essais par adresse e-mail et IP, 30 par IP, sur 15 minutes. Inscription : 10 par heure et par IP.
- **Journal.** Ajout seul, protégé par la base. Il ne contient ni mot de passe, ni jeton, ni e-mail, mais il contient des adresses IP.
- **Erreurs.** Aucun détail technique n'est envoyé au client.

### Limites connues, à régler avant l'ouverture

- Pas de double authentification pour admin et support.
- Pas de vérification d'e-mail ni de mot de passe oublié : il faut d'abord un service d'e-mail.
- L'inscription révèle si une adresse a déjà un compte. La vérification par e-mail permettra de le corriger.
- Les compteurs de limites sont en mémoire : ils repartent à zéro au redémarrage et ne sont pas partagés entre plusieurs serveurs.
- L'offre de bienvenue est limitée par compte utilisateur, pas encore par personne : il faut la vérification d'identité.
- Durée de conservation des adresses IP et suppression d'un compte à définir avec l'avocat.
- Le compte PostgreSQL de l'API est aussi celui des migrations. En production, donner à l'API un compte sans droit de modifier les tables.

## Mettre en production

Rien n'est déployé. Le moment venu : `NODE_ENV=production`, HTTPS devant l'API, `TRUST_PROXY` égal au nombre réel de proxys, `CORS_ORIGINS` en https, base privée avec sauvegardes, secrets dans l'hébergeur. L'API et le site doivent partager le même domaine principal, par exemple `api.exemple.fr` et `exemple.fr`.
Construire avec `npm ci && npm run build`, puis lancer `node dist/cli/migrate.js`, `node dist/cli/sync-catalog.js ../site/config.js` et `node dist/server.js`.
