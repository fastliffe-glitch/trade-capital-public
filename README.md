# Trade Capital

Projet de prop firm : des traders passent un challenge sur un compte simulé et reçoivent 80 % de leurs gains, dans la limite d'un plafond.

**Rien n'est en vente et rien n'est en ligne.** Ce dépôt contient un site, un espace client, une administration et leur serveur, en préparation. Les comptes sont simulés et les paiements sont des tests. Il n'y a ni société, ni paiement, ni compte ouvert, et les prix et règles peuvent changer. Les textes légaux sont des projets.

## Reprendre le projet avec ChatGPT

Donnez à ChatGPT le lien de ce dépôt et écrivez : « Lis AGENTS.md, puis continue le projet. » Pour qu'il puisse enregistrer ses changements ici, connectez GitHub dans ChatGPT.

`AGENTS.md` contient les décisions, les prix et les règles à respecter. `PROJECT_CONTEXT.md` dit où en est chaque partie, et `TODO.md` ce qu'il reste à faire.

## Voir le site seul

Ouvrez `site/index.html` dans un navigateur. Il n'y a rien à installer. L'essai reste alors dans le navigateur.

## Lancer toute la plateforme

Il faut Node.js 22 et Docker.

```
cd backend
npm ci
npm run env:init          # crée .env avec des secrets neufs
docker compose up -d --wait
npm run db:migrate
npm run catalog:sync
npm run dev               # dans un terminal
npm run dev:worker        # dans un deuxième terminal
```

Ouvrez http://localhost:3000. Les e-mails sont écrits dans `backend/.mails`. Pour devenir administrateur, inscrivez-vous puis lancez `npm run user:role -- votre@adresse.fr admin`. L'administration est sur `/admin.html`.

Mise en ligne : [DEPLOYMENT.md](DEPLOYMENT.md).

## Lancer les tests

```
cd backend
docker compose exec db createdb -U trade_capital trade_capital_test    # une seule fois
npm run typecheck && npm test        # demande pg_dump et pg_restore 16
cd ..
node tests/regles.test.js
python3 tests/parcours.py 390
python3 tests/e2e.py http://localhost:3000 backend/.mails ADRESSE_DE_LA_BASE 1280
```

`e2e.py` va vite : mettez `RATE_LIMIT_PER_MINUTE=3000` dans `.env` pour lui. Les deux derniers demandent `pip install playwright` et `playwright install chromium`. `e2e.py` crée des clients : utilisez une base de test.

## Documents

| Fichier | Contenu |
| --- | --- |
| [PRODUCTION_CHECKLIST.md](PRODUCTION_CHECKLIST.md) | Ce qui empêche encore de vendre, et les résultats des tests |
| [AUDIT.md](AUDIT.md) | Ce qui existe, ce qui est simulé, ce qui manque, risques et coûts |
| [INTEGRATIONS.md](INTEGRATIONS.md) | TradeLocker, paiement, e-mails, identité |
| [DEPLOYMENT.md](DEPLOYMENT.md) | Mise en ligne, sauvegardes, pannes, secrets |
| [SECURITY.md](SECURITY.md) | Protections et limites |
| [ROADMAP.md](ROADMAP.md) et [TODO.md](TODO.md) | Suite |
| [backend/README.md](backend/README.md) | API et base de données |

## Dossiers

| Dossier | Contenu |
| --- | --- |
| `site/` | Site public, `espace.html` (clients) et `admin.html` (équipe) |
| `backend/` | API, tâches de fond, base de données et leurs tests |
| `deploy/` | Installation en ligne |
| `images/` | Style validé et sources des images 3D |
| `tests/` | Règles du site et parcours dans un navigateur |

Tous droits réservés. Aucune licence d'utilisation n'est accordée.
