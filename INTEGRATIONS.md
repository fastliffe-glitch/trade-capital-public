# Intégrations

## Plateforme de trading

| Plateforme | Accès pour un développeur | Conclusion |
| --- | --- | --- |
| **TradeLocker** | API publique documentée, comptes de démonstration gratuits. La création de comptes demande un contrat | **Choisie en premier** : c'est la seule testable sans contrat |
| Match-Trader | API documentée. L'accès d'essai se demande | Deuxième choix |
| MetaTrader 5 | L'API Manager demande une licence ou un courtier partenaire | Plus tard |
| cTrader | L'application doit être acceptée | Plus tard |

Le code est dans `backend/src/trading/tradelocker.ts` (appels) et `sync.ts` (lecture et règles).

**Ce qui est écrit** : connexion et renouvellement du jeton, solde, valeur, positions, ordres, historique, prix d'entrée et de sortie, stop, objectif, frais, violations, reprise après une panne, respect des limites d'appels. Seule l'adresse de démonstration est acceptée par la configuration.

**Ce qui est testé** : tout cela contre un faux serveur écrit d'après leur documentation. **Rien n'a encore été essayé contre le vrai serveur.**

### Pour le relier

1. Créer un compte de démonstration gratuit sur tradelocker.com.
2. Remplir `TRADELOCKER_EMAIL`, `TRADELOCKER_PASSWORD` et `TRADELOCKER_SERVER` dans `backend/.env`, jamais dans GitHub.
3. Relancer le serveur et le worker. L'achat propose alors TradeLocker.
4. Dans l'administration, ouvrir le compte en attente et donner son numéro et son `accNum`.
5. Passer quelques ordres sur TradeLocker et comparer chaque montant avec l'espace client.

### Ce qui demande un contrat

- La création automatique des comptes : l'API « Brand » et sa clé.
- L'arrêt du compte sur la plateforme quand une limite est dépassée. Aujourd'hui, le compte s'arrête chez nous, mais la personne peut encore cliquer sur TradeLocker.
- Un serveur, des marchés et un nom à la marque.

## Paiement

Le contrat commun est dans `backend/src/payments/provider.ts`. Un nouveau prestataire demande un seul fichier qui le respecte.

| Prestataire | État |
| --- | --- |
| Bac à sable interne | Marche de bout en bout. Interdit en production |
| Stripe, mode test | Écrit, testé avec `stripe-mock`. Toute clé réelle est refusée au démarrage. Stripe interdit cette activité sans accord écrit |
| NOWPayments (crypto), compte de test | Écrit : page de paiement, confirmation signée, montant incomplet. Testé contre un faux serveur seulement. Refusé en production. **Jamais essayé contre leur vrai bac à sable** |
| PayPal | Seulement dans le bac à sable interne. PayPal demande un accord préalable pour cette activité |
| Prestataire réel | Aucun |

Pour essayer Stripe en mode test : `PAYMENT_PROVIDER=stripe`, une clé `sk_test_`, puis un webhook vers `/v1/webhooks/stripe` et son secret `whsec_`. La liste des événements à cocher est dans `backend/src/payments/stripe.ts`.

Le client choisit carte, PayPal ou crypto sur la page de commande. Chaque moyen va au prestataire qui le propose.

### Pour relier NOWPayments en test

1. Créer un compte sur sandbox.nowpayments.io.
2. Remplir `NOWPAYMENTS_URL`, `NOWPAYMENTS_API_KEY` et `NOWPAYMENTS_IPN_SECRET`, jamais dans GitHub.
3. Donner l'adresse publique `/v1/webhooks/nowpayments` à leur page de réglages.
4. Payer une commande de test et contrôler la facture et le compte créé.

Les remboursements crypto se font à la main sur leur page. L'équipe note ensuite la référence dans l'administration.

### Versements aux clients

Le client donne une adresse crypto ou un IBAN, chiffré dans la base. Seul un administrateur voit l'adresse complète, et chaque lecture est au journal. La plateforme n'envoie jamais d'argent : l'administrateur fait l'envoi lui-même, puis note la référence.

## E-mails

N'importe quel fournisseur SMTP, avec `SMTP_URL`. Avant l'ouverture : régler SPF, DKIM et DMARC sur le domaine.

## Identité

Aucun prestataire. L'équipe fait le contrôle ailleurs et note « vérifiée » ou « refusée » dans la fiche client. Aucun document n'est gardé par l'application.
