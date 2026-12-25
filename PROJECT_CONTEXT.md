# Contexte du projet

État au 25 décembre 2026. Les décisions et les règles à respecter sont dans `AGENTS.md`, qui passe avant ce fichier.

## But

Une prop firm en service réel, prête à vendre des challenges sur comptes simulés. Une intégration n'est dite opérationnelle qu'après un essai complet avec le vrai service.

## Où en est chaque partie

| Partie | État |
| --- | --- |
| Site public `site/index.html` | Fonctionne seul, ou relié à l'API quand elle le sert |
| Espace client `site/espace.html` | Fonctionne, tout vient de l'API |
| Administration `site/admin.html` | Fonctionne, tout vient de l'API |
| API et tâches de fond `backend/` | Fonctionnent, testées |
| Installation `deploy/` | Testée sur une machine locale, **aucun serveur public** |
| Paiement | Test seulement. Jamais essayé avec le vrai Stripe |
| TradeLocker | Écrit, jamais essayé avec le vrai serveur |
| Identité | Notée à la main par l'équipe |
| Société, avocat, prestataire de paiement | Non |

**Décision : NO-GO.** Le détail est dans `PRODUCTION_CHECKLIST.md`.

## Choix techniques

- `site/config.js` est la seule source des prix et des règles. `npm run catalog:sync` les copie dans la base. Un compte garde toujours la version des règles de son achat.
- Une application Node.js, un worker et une base PostgreSQL. Pas de microservice.
- Le serveur décide du prix, des règles et des droits. Le navigateur n'est jamais cru.
- `site/env.js` dit si l'API est là. Le fichier du dépôt répond non : le site reste alors autonome. L'API le remplace quand elle sert le site.
- Les jours de trading changent à minuit, heure de Paris.
- Les montants sont en centimes et les pourcentages en points de base.

## Où trouver quoi

| Sujet | Fichier |
| --- | --- |
| Ce qui existe, risques, coûts | `AUDIT.md` |
| Étapes et tâches | `ROADMAP.md`, `TODO.md` |
| Mise en ligne, sauvegardes, pannes | `DEPLOYMENT.md` |
| Sécurité | `SECURITY.md` |
| Ce qui empêche de vendre | `PRODUCTION_CHECKLIST.md` |
| TradeLocker, paiement, e-mails | `INTEGRATIONS.md` |
| API, tables, commandes | `backend/README.md` |

## Vocabulaire du code

| Code | Site |
| --- | --- |
| `deux`, `une`, `direct` | 2 étapes, 1 étape, Instant |
| `trial` | Essai gratuit |
| `challenge` | Compte acheté |
| `rewarded` | Compte récompensé |
| `contest` | Compte du concours |
| `welcome` | Offre de bienvenue |
