# Audit de Trade Capital

Fait le 25 décembre 2026 sur la branche `production/platform-foundation`. « Testé » veut dire : vérifié par un test automatique ou par un essai décrit dans `PRODUCTION_CHECKLIST.md`.

## Avant ce travail

Le site était complet mais tout se passait dans le navigateur : essai gratuit, règles, parrainage et VIP. Le serveur savait seulement inscrire, connecter, créer un essai vide et garder un brouillon de commande. Il n'y avait ni e-mail, ni paiement, ni trading, ni administration, ni installation en ligne.

## Fonctions qui existent et sont testées

| Domaine | Ce qui marche |
| --- | --- |
| Comptes clients | Inscription, connexion, e-mail vérifié, mot de passe oublié, profil, double authentification, rôles trader, support et admin |
| Essai gratuit | 14 jours, objectif réduit de moitié, un seul à la fois, illimité |
| Challenges | 3 formules, 5 tailles, phases, règles calculées sur le serveur, historique qui ne peut pas être modifié |
| Achat | Choix, facturation, page de paiement, confirmation signée, facture, compte ouvert automatiquement, refus, annulation, rétractation, remboursement |
| Compte récompensé | Contrôle d'identité noté par l'équipe, validation, demande de versement, plafond, paiement noté par l'équipe |
| Avantages | Parrainage 20 % / 20 %, bons, VIP, concours et lots |
| Équipe | Tableau de bord, 19 listes, export CSV, fiches, support, alertes, journal, agents |
| Exploitation | Tâches de fond, sauvegardes chiffrées et relues, HTTPS, contrôles de santé |

## Fonctions simulées

Elles sont marquées comme telles à l'écran.

- **Marché.** Le simulateur interne invente les prix. Ils ne suivent aucun vrai cours, et une personne qui connaît la graine secrète peut les prévoir. Il ne convient donc à aucun compte payé.
- **Paiement.** Le bac à sable interne remplace un prestataire. Aucun argent ne circule.
- **Site seul.** Sans serveur, `site/index.html` garde son ancien mode : l'essai reste dans le navigateur.

## Écrit, mais jamais essayé avec le vrai service

- **TradeLocker** : essayé contre un faux serveur qui suit sa documentation, jamais contre leur serveur de démonstration.
- **Stripe en mode test** : essayé contre `stripe-mock`, l'outil officiel qui imite leur API, jamais avec un vrai compte de test.
- **Certificat HTTPS public** : essayé avec un certificat local. Il faut un nom de domaine.
- **Envoi d'e-mails** : essayé avec un serveur SMTP local, jamais vers une vraie boîte.

## Fonctions absentes

- Prestataire de paiement réel, et virement automatique des versements.
- Contrôle d'identité relié à un spécialiste : l'équipe note seulement le résultat.
- Création automatique des comptes TradeLocker : elle demande un contrat.
- Prix de marché réels pour les comptes payés sans TradeLocker.
- 21 langues, chat en direct, WhatsApp, application mobile.
- Suppression et export de ses données par le client lui-même. Aujourd'hui, il doit écrire au support.
- Changement d'adresse e-mail.
- Modèle d'IA pour l'agent support.
- Envoi des journaux hors du serveur, et surveillance depuis l'extérieur : à brancher à l'installation.

## Risques

| Risque | Niveau | Réponse |
| --- | --- | --- |
| Un prestataire de paiement refuse l'activité. Stripe [interdit](https://stripe.com/legal/restricted-businesses) le « funded prop trading » | Bloquant | Le code refuse toute clé Stripe réelle. Trouver un prestataire et son accord écrit |
| Le challenge payant est vu comme un jeu d'argent, ou l'offre comme un service financier | Bloquant | Avis écrit d'un avocat avant toute vente |
| Un client profite d'un écart de prix ou de temps sur la plateforme | Élevé | Aucun compte payé en production avec le simulateur. À tester avec TradeLocker |
| Une perte entre deux lectures de TradeLocker est vue en retard | Élevé | Lecture toutes les 30 secondes. Demander à TradeLocker de couper le compte de son côté |
| Une personne crée plusieurs identités | Moyen | Adresse IP partagée signalée. Un vrai contrôle d'identité est nécessaire |
| Une seule machine : si elle tombe, le service s'arrête | Moyen | Sauvegarde restaurée en quelques minutes. Copie hors de la machine obligatoire |
| Les limites de requêtes sont en mémoire | Faible | Suffisant avec une seule API. À déplacer si l'on en lance plusieurs |
| Google Fonts reçoit l'adresse IP des visiteurs | Faible | Copier les polices sur le site avant l'ouverture |
| Un ancien envoi a mis 53 Mo de fichiers inutiles dans l'historique Git | Faible | Aucun secret dedans. Les retirer demande de réécrire l'historique |

## Coût technique estimé

Prix publics relevés en décembre 2026, hors TVA. Ils changent souvent.

| Poste | Choix possible | Par mois |
| --- | --- | --- |
| Serveur de production, 4 cœurs et 8 Go | [Hetzner CX33 ou CPX32](https://docs.hetzner.com/general/infrastructure-and-availability/price-adjustment/) | 8,49 à 35,49 € |
| Serveur de test | Hetzner CX33 | 8,49 € |
| E-mails | [Brevo](https://www.brevo.com/products/transactional-email/) : 300 par jour gratuits, puis dès 9 $ | 0 à 9 $ |
| Contrôle d'identité | [Sumsub](https://sumsub.com/pricing/) : 1,35 $ par contrôle | 149 $ au moins |
| Copie des sauvegardes, surveillance, domaine | Supposition | 5 à 20 € |
| TradeLocker | Prix sur demande, inconnu | À demander |
| Paiement | Prestataire à trouver. [NOWPayments](https://nowpayments.io/blog/prop-firm-payment-processors), qui vend ce service, cite 4 à 8 % pour les cartes | Selon les ventes |

Sans TradeLocker ni paiement, compter environ 150 à 200 € par mois, surtout pour l'identité.

## Tests nécessaires avant l'ouverture

La liste complète, avec l'état de chacun, est dans `PRODUCTION_CHECKLIST.md`. Il manque surtout : un paiement complet chez le prestataire choisi, une synchronisation avec le vrai TradeLocker, un audit de sécurité par une personne extérieure et une restauration sur la machine de production.
