# À faire

Une phase commence quand la précédente est finie et vérifiée.

## Phase 1 : backend sécurisé

- [x] API, base PostgreSQL et migrations
- [x] Inscription, connexion, sessions, mots de passe Argon2id
- [x] Rôles trader, support et admin
- [x] Validation, limites de demandes, CORS, contrôle de l'origine
- [x] Essais simulés, brouillons de commande, journal
- [x] Tests et documentation
- [ ] Relire et fusionner `feature/backend-foundation` dans `main`

## Phase 2, proposée : comptes clients de bout en bout

- [ ] Choisir l'hébergement, la base et le service d'e-mail
- [ ] Vérification d'e-mail et mot de passe oublié
- [ ] Double authentification pour admin et support
- [ ] Pages d'inscription et de connexion sur le site, reliées à l'API
- [ ] Essai gratuit enregistré sur le serveur
- [ ] Écran d'administration
- [ ] Tests lancés à chaque envoi sur GitHub, sauvegardes, alertes

## Phase 3, proposée : trading

- [ ] Accès d'essai chez Match-Trader ou une autre plateforme
- [ ] Calcul des règles sur le serveur, avec de vrais prix de marché
- [ ] Arrêt automatique d'un compte, testé de bout en bout

## Phase 4, proposée : vente

- [ ] Prestataire de paiement qui accepte les prop firms. Stripe les interdit
- [ ] Paiement, remboursement et facture, d'abord en environnement de test
- [ ] Vérification d'identité et versements
- [ ] Parrainage, concours et VIP
- [ ] Passage aux prix normaux après 1 500 ventes
- [ ] Langues et support

## Bloqué par une décision ou un tiers

- [ ] Société créée, nécessaire aux contrats de plateforme et de paiement
- [ ] Avis écrit de l'avocat, y compris sur `site/legal.html`
- [ ] Vérification du nom
- [ ] Durée de conservation des données et des adresses IP
