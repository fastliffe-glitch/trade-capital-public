# Contexte du projet

État au 25 décembre 2026. Les décisions et les règles à respecter sont dans `AGENTS.md`, qui passe avant ce fichier.

## But

Une prop firm en service réel, prête à vendre des challenges sur comptes simulés : vrais services, base de production, connexion sécurisée, paiement compatible, plateforme de trading reliée. Les mocks sont permis seulement dans les tests. Une intégration n'est dite opérationnelle qu'après un test complet de bout en bout.

## Où en est chaque partie

| Partie | État | Vérifié par |
| --- | --- | --- |
| Site `site/` | Fonctionne seul, sans serveur. Essai avec prix fictifs | `tests/` |
| Backend `backend/` | Phase 1 faite, testée en local, non déployée | `backend/test/` |
| Site relié au backend | Non | |
| E-mails | Non | |
| Paiement | Non. Les commandes restent des brouillons | |
| Plateforme de trading | Non. `tradingConnected` vaut toujours `false` | |
| Vérification d'identité | Non | |
| Hébergement et domaine | Non | |
| Société et avis écrit de l'avocat | Non | |

## Choix techniques

- Le site et l'API sont séparés. Le site reste statique et marche sans l'API.
- `site/config.js` est la seule source des prix et des règles. `npm run catalog:sync` les copie dans la base.
- Une seule application Node.js et une seule base PostgreSQL. Pas de microservice ni de Redis tant que ce n'est pas nécessaire.
- Le serveur décide du prix, des règles et des droits. Le navigateur n'est jamais cru.
- Détails : `backend/README.md`.

## Vocabulaire du code

| Code | Site |
| --- | --- |
| `deux`, `une`, `direct` | 2 étapes, 1 étape, Instant |
| `trial` | Essai gratuit |
| `challenge` | Compte acheté |
| `rewarded` | Compte récompensé |
| `contest` | Compte du concours |
| `welcome` | Offre de bienvenue |
