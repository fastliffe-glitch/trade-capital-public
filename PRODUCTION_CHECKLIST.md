# GO / NO-GO

**Décision au 25 décembre 2026 : NO-GO. Le produit n'est pas prêt à vendre.**

Le statut passe à GO seulement quand chaque ligne critique porte « Validé ». Le serveur applique déjà ce verrou : en production, il refuse de démarrer avec les ventes ouvertes ou un paiement de test.

- **Validé** : vérifié de bout en bout.
- **Validé en test** : marche avec le bac à sable, le simulateur ou un faux serveur. Ne suffit pas pour vendre.
- **Non** : à faire.

## Points critiques

| Point | État | Preuve ou ce qui manque |
| --- | --- | --- |
| Paiement réel | **Non** | Aucun prestataire. Son accord écrit est obligatoire |
| Paiement de test | Validé en test | Succès, refus, annulation, webhook signé, doublon et montant faux : `parcours.test.ts`, `stripe.test.ts`, `e2e.py`. À refaire avec un vrai compte Stripe de test |
| Création du challenge après paiement | Validé en test | Une seule création même si la confirmation arrive plusieurs fois |
| Calcul des règles | Validé en test | Limites fixes et suiveuses, meilleur jour, jours minimum, changement d'heure : `unit.test.ts`, `parcours.test.ts` |
| Synchronisation TradeLocker | **Non** | Écrite et testée contre un faux serveur, pannes comprises. Jamais essayée avec le vrai |
| Prix de marché pour un compte payé | **Non** | Le simulateur est réservé aux essais |
| Versement | Validé en test | Demande, contrôle, accord et référence. Le virement reste manuel |
| Remboursement | Validé en test | Total, partiel, refus et panne du prestataire |
| Contrôle d'identité | **Non** | Aucun prestataire. L'équipe note le résultat |
| Sauvegarde restaurée | Validé en test | Base effacée puis restaurée, comptes de lignes identiques, connexion et achat refaits ensuite. À refaire sur la vraie machine |
| Copie des sauvegardes hors de la machine | **Non** | À brancher à l'installation |
| Sécurité | **Non** | Tests internes passés, aucune faille connue dans les dépendances. Audit extérieur à faire |
| E-mails | Validé en test | Envoi SMTP, reprise après une panne. Manque un vrai fournisseur et SPF, DKIM, DMARC |
| Support | Validé en test | Messages et réponses. Manque une personne nommée et un délai de réponse |
| Mesure d'audience | Validé en test | Pages vues sans cookie, et étapes jusqu'à l'achat |
| Limites de coût | Validé en test | Budget par agent, plafond de versement par compte, somme maximale due visible. Manque une alerte de facture chez l'hébergeur |
| Surveillance extérieure et journaux gardés ailleurs | **Non** | À brancher à l'installation |
| HTTPS sur le vrai domaine | **Non** | Essayé avec un certificat local |

## Points juridiques, tous critiques

| Point | État |
| --- | --- |
| Société créée | **Non** |
| Avis écrit d'un avocat sur le challenge payant, le concours, le VIP et les pays | **Non** |
| Textes de `site/legal.html` complétés et relus, données et cookies compris | **Non** |
| Nom vérifié | **Non** |
| Factures : vendeur, TVA et numérotation relus par un comptable | **Non** |

## Conditions de lancement

1. Toutes les lignes ci-dessus sont validées, avec la date et le nom de la personne.
2. Un essai privé de deux semaines s'est passé sans erreur de calcul.
3. La première semaine, les ventes sont limitées en nombre et contrôlées chaque jour.
4. On arrête aussitôt les ventes si : une règle est mal calculée, une confirmation de paiement se perd, la plateforme reste muette plus d'une heure, ou aucune sauvegarde ne réussit en 26 heures.
5. Aucune publicité ne part avant ces quatre points.

Pour ouvrir un jour les ventes, il faut écrire le fichier du prestataire réel et retirer le verrou de `backend/src/config.ts`. C'est voulu : un simple réglage ne peut pas ouvrir la vente par erreur.

## Résultats des tests, 25 décembre 2026

| Test | Commande | Résultat |
| --- | --- | --- |
| Serveur : unités, API, règles, droits, paiement, webhooks, synchronisation, pannes, sauvegarde | `npm test` | 140 réussis sur 140 |
| Types | `npm run typecheck` | Aucune erreur |
| Dépendances | `npm audit --omit=dev` | 0 faille connue |
| Règles du site | `node tests/regles.test.js` | `ok` |
| Site seul, 390 et 1280 px | `tests/parcours.py` | Aucune erreur, aucun débordement |
| Parcours complet, 390 et 1280 px | `tests/e2e.py` | Réussi, sur l'installation de développement et sur l'installation Docker en HTTPS |
| Mise à jour, retour en arrière, base coupée | À la main sur Docker | Réussi. Le service reprend seul |
| Panne totale | À la main sur Docker | Base restaurée, données identiques |

Le parcours complet comprend : inscription, e-mail, essai, ordres, achat refusé puis accepté, facture, support, double authentification, administration, concours, identité, versement, remboursement et nouveau mot de passe.

### Test de charge

`backend/scripts/charge.mjs`, 100 connexions en même temps, une seule API, sur une machine de 4 cœurs qui portait aussi la base et le test.

| Page | Débit | 99 % des réponses |
| --- | --- | --- |
| Accueil | 6 314 par seconde | sous 27 ms |
| Catalogue | 1 173 par seconde | sous 104 ms |
| Compte connecté | 541 par seconde | sous 303 ms |
| Ordres du simulateur, 40 traders | 359 par seconde | sous 247 ms |

Aucune erreur. Ce test dure 8 secondes par page : il ne dit rien d'une charge tenue plusieurs jours.
