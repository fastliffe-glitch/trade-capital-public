# Trade Capital

Projet de prop firm : des traders passent un challenge sur un compte simulé et reçoivent 80 % de leurs gains, dans la limite d'un plafond.

**Rien n'est en vente.** Ce dépôt contient le code d'un site et de son backend, en préparation. Il n'y a ni société, ni paiement, ni compte ouvert, et les prix et règles peuvent changer. Les textes légaux sont des projets.

## Reprendre le projet avec ChatGPT

Donnez à ChatGPT le lien de ce dépôt et écrivez : « Lis AGENTS.md, puis continue le projet. » Pour qu'il puisse enregistrer ses changements ici, connectez GitHub dans ChatGPT.

`AGENTS.md` contient les décisions, les prix et les règles à respecter. `PROJECT_CONTEXT.md` dit où en est chaque partie, et `TODO.md` ce qu'il reste à faire.

## Voir le site

Ouvrez `site/index.html` dans un navigateur, ou lancez :

```
cd site
python3 -m http.server 8000
```

Puis ouvrez http://localhost:8000. Il n'y a rien à installer.

## Lancer le backend

Il faut Node.js 22 et Docker. Le site n'utilise pas encore le backend.

```
cd backend
npm ci
cp .env.example .env    # puis remplacer changer_ce_mot_de_passe aux trois endroits
docker compose up -d --wait
npm run db:migrate
npm run catalog:sync
npm run dev
```

Détails, routes et sécurité : [backend/README.md](backend/README.md).

## Lancer les tests

```
node tests/regles.test.js
python3 tests/parcours.py 390
python3 tests/parcours.py 1280
cd backend
docker compose exec db createdb -U trade_capital trade_capital_test    # une seule fois
npm test
```

## Dossiers

| Dossier | Contenu |
| --- | --- |
| `site/` | Le site complet |
| `backend/` | L'API, la base de données et leurs tests |
| `images/` | Image du style validé |
| `tests/` | Vérification des règles de trading et des pages |

Tous droits réservés. Aucune licence d'utilisation n'est accordée.
