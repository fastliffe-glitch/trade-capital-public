# Backend de Trade Capital

L'API et les tâches de fond : comptes clients, essais, challenges, règles, achat, versements, avantages, support et administration.

**Rien n'est en ligne et rien n'est réel :** paiements de test, comptes simulés. L'état exact est dans [`../PRODUCTION_CHECKLIST.md`](../PRODUCTION_CHECKLIST.md).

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
  src/server.ts      démarrage de l'API
  src/worker.ts      démarrage des tâches de fond, un seul à la fois
  src/docs.ts        description de chaque route, vérifiée par un test
  src/db/            tables et connexion
  src/security/      mots de passe, sessions, droits
  src/modules/       routes
  src/services/      commandes, comptes, versements, concours, VIP, listes
  src/trading/       règles, marché fictif, TradeLocker
  src/payments/      bac à sable et Stripe test
  src/mail/          file d'attente et modèles d'e-mails
  src/jobs/          tâches de fond
  src/agents/        agents à permissions limitées
  src/catalog-sync.ts  copie des règles et prix de site/config.js
  src/audit.ts       journal
  src/cli/           commandes
  scripts/charge.mjs test de charge
  test/              tests
```

## Installer et démarrer

Voir le [README principal](../README.md). `npm run env:init` crée `.env`. `localhost` et `127.0.0.1` sont deux adresses différentes pour le navigateur : gardez celle de `PUBLIC_URL`.

### Commandes

| Commande | Effet |
| --- | --- |
| `npm run env:init` | Crée `.env` avec des secrets neufs |
| `npm run dev`, `npm run dev:worker` | Lance l'API, ou les tâches de fond, et relance à chaque changement |
| `npm run build` puis `npm start` | Construit puis lance la version compilée |
| `npm run db:migrate` | Applique les migrations manquantes |
| `npm run db:generate -- --name nom` | Prépare une migration après un changement de `src/db/schema.ts` |
| `npm run catalog:sync` | Copie les règles et prix de `site/config.js`. À relancer après chaque changement |
| `npm run user:role -- adresse rôle` | Change un rôle et ferme les sessions de la personne |
| `npm run user:reset-2fa -- adresse` | Retire la double authentification d'une personne, après contrôle |
| `npm run secrets:rotate` | Chiffre de nouveau avec la première clé de `APP_SECRETS` |
| `npm run backup -- une` | Sauvegarde chiffrée, restaurée pour contrôle. Demande `BACKUP_SECRET` et `BACKUP_DIR` |
| `node scripts/charge.mjs` | Test de charge, sur une base de test |
| `npm run typecheck` | Contrôle les types |
| `npm test` | Lance les tests. **Vide la base `TEST_DATABASE_URL`**, dont le nom doit finir par `_test` |

## Variables

Toutes sont expliquées dans `.env.example`. `DATABASE_URL`, `CORS_ORIGINS`, `APP_SECRETS` et `SIMULATOR_SEED` sont obligatoires. `TEST_DATABASE_URL` et `DEV_DB_PASSWORD` servent seulement sur votre machine.

## Routes

La description complète, au format OpenAPI, est générée par le serveur : `GET /v1/openapi.json`. Elle s'ouvre dans Swagger Editor ou Postman. Sa source est `src/docs.ts`.

| Groupe | Contenu |
| --- | --- |
| `/health/*` | État du serveur, de la base et des tâches de fond |
| `/v1/auth/*` | Inscription, connexion, e-mail, mot de passe, double authentification |
| `/v1/catalog` | Formules, tailles, prix. Un prix `null` veut dire « Bientôt » |
| `/v1/accounts/*` | Essais, comptes, positions, ordres, événements |
| `/v1/orders/*`, `/v1/invoices/*` | Commandes, prix, paiement, rétractation, factures |
| `/v1/webhooks/*` | Confirmations signées du prestataire de paiement |
| `/v1/payouts`, `/v1/advantages`, `/v1/contests/*`, `/v1/tickets/*`, `/v1/notifications` | Versements, parrainage et VIP, concours, support, messages |
| `/v1/admin/*` | Équipe. Les actions sensibles demandent le rôle admin et sont notées au journal |

Les corps sont en JSON. La session est dans un cookie.

Une erreur a toujours la forme `{ "error": { "code", "message", "details", "requestId" } }`.

## Base de données

Les tables et leurs commentaires sont dans `src/db/schema.ts`.

- Les montants sont en centimes et les pourcentages en points de base (100 = 1 %), sans nombre à virgule.
- Un changement de règle ou de prix crée une nouvelle version. Les comptes et commandes existants gardent la leur.
- Le journal, les événements des comptes et les factures sont en ajout seul. La base refuse elle-même une modification.
- La base refuse aussi deux essais actifs, un challenge sans commande et un total versé au-dessus du plafond.

## Règles de trading

Le calcul est dans `src/trading/rules.ts`, sans base ni réseau. Le simulateur et TradeLocker l'utilisent tous les deux. Le simulateur rejoue le marché pas à pas depuis le dernier contrôle : une limite touchée pendant que personne ne regarde est donc vue.

## Sécurité et mise en ligne

Voir [`../SECURITY.md`](../SECURITY.md) et [`../DEPLOYMENT.md`](../DEPLOYMENT.md).
