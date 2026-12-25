# Guide de reprise pour un assistant IA

À lire en entier avant de modifier le projet. État au 25 décembre 2026.

## Comment travailler avec le propriétaire

- Répondre en français simple, court, le résultat d'abord.
- Montrer une image avant tout changement de style.
- Le niveau attendu est celui de FTMO : écriture, taille du texte, finition. Ne pas copier ses textes ni son design.
- Ordre voulu : finir tout le projet, puis créer la société.

## Décisions validées

**Nom et style.** Trade Capital. Style « Nuit » : fond noir, police Poppins, bouton principal blanc, accent bleu clair. Titres proches de la taille de FTMO (84 px sur ordinateur, 35 px sur téléphone à l'accueil), pas plus grands. Phrase d'accueil choisie : « Tradez. Progressez. Soyez récompensé. » et images 3D faites pour le projet, voir `images/accueil-ordinateur.png`. Le site ne doit pas ressembler à un modèle de boutique.

**Challenge 2 étapes, seul en vente à l'ouverture**

| Compte simulé | Prix de lancement (1 500 premières ventes) | Ensuite |
| --- | --- | --- |
| 10 000 $ | 13 € | 22 € |
| 25 000 $ | 28 € | 41 € |
| 50 000 $ | 54 € | 85 € |
| 100 000 $ | 89 € | 165 € |

**Offre de bienvenue.** Premier challenge 2 étapes de 50 000 $ simulés à 9,99 € pour chaque nouvel inscrit. Une fois par personne, identité vérifiée avant l'ouverture, 250 $ versés au total au plus, puis le compte ferme.

**Concours mensuel.** Entrée gratuite sans achat, 500 places, compte simulé de 50 000 $. Lots : challenge 100K, 50K et 25K, plus des avantages.

**VIP.** 4 comptes amenés au plafond et aucun compte récompensé perdu depuis 4 mois : 90 % des gains, plafond de 4 %. VIP Elite, après 3 mois et 3 autres comptes : plafond de 6 %.

**Parrainage.** 20 % pour l'invité, 20 % pour le parrain, 3 invités au plus.

**Règles de trading**

| | 2 étapes | 1 étape | Instant |
| --- | --- | --- | --- |
| Objectif | 10 % puis 5 % | 10 % | Aucun |
| Perte par jour | 5 % | 3 % | 3 % |
| Perte totale | 10 %, fixe | 10 %, suiveuse en fin de journée | 6 %, suiveuse en direct |
| Jours minimum | 4 par phase | Aucun | Aucun |
| Meilleur jour | Aucune règle | 50 % du gain au plus | 20 % du gain au plus |

Pour toutes : 80 % des gains, premier versement dès le 14e jour, total versé plafonné à 2 % du compte puis fermeture, pas de remboursement en cas de réussite, pas de durée limite.

## Choix proposés, pas encore confirmés par le propriétaire

- 1 étape, Instant et 200K affichés « Bientôt », sans prix. L'essai gratuit les propose déjà.
- La réduction de parrainage ne s'applique pas au challenge à 9,99 €. L'invité la garde pour un challenge au prix normal.

## Le code

Site statique, sans installation ni compilation. Dans `site/` :

- `config.js` : nom, prix, règles, offre, concours, VIP, plateformes. **Toujours commencer ici.** Un prix `null` affiche « Bientôt » et ferme la vente.
- `engine.js` : calcul des limites, des phases et des versements.
- `app.js` : pages, essai gratuit, commande, assistant.
- `index.html`, `style.css` : structure et style.
- `legal.html` : textes légaux. Ses prix sont écrits à la main, donc à changer avec `config.js`.

Dans Claude, `claude.use('db')` garde l'essai et `claude.use('sample')` fait répondre l'assistant. Ailleurs, l'essai reste dans le navigateur et l'assistant répond avec la FAQ. Un vrai site devra appeler une API d'IA depuis un serveur, jamais avec une clé dans le navigateur.

Le backend de `backend/` est séparé : le site ne l'appelle pas encore. Lire `backend/README.md` avant d'y toucher. Après un changement de prix ou de règle dans `config.js`, lancer `npm run catalog:sync`. Avant chaque envoi qui touche `backend/`, lancer aussi `npm run typecheck` et `npm test` dans ce dossier.

Avant chaque envoi :

```
node tests/regles.test.js
python3 tests/parcours.py 390
python3 tests/parcours.py 1280
```

Le premier doit afficher `ok`. Les deux autres ne doivent afficher ni `ERR` ni `LARGE`.

## À ne jamais faire

- Ouvrir un paiement, une prévente ou une publicité avant la société et l'avis écrit de l'avocat.
- Inventer un avis, une statistique, un gagnant ou un classement. Un exemple doit porter le mot « Exemple ».
- Présenter comme disponible ce qui n'existe pas : plateformes, langues, chat, WhatsApp.
- Écrire « le moins cher du marché », « le meilleur », « revenu garanti », « compte réel » ou « capital confié ».
- Mettre un prix barré ou un compte à rebours.
- Citer « 80 % des gains » sans le plafond à côté, ou une taille de compte sans le mot « simulé ».
- Mettre une clé, un mot de passe, une donnée personnelle, un budget ou un calcul de rentabilité dans ce dépôt : il est public.

## Ce qui n'existe pas encore

1. **Inscription, connexion et base de données.** Le site n'enregistre aucun client et aucune commande.
2. **Outil d'administration** : comptes, versements, identité, concours, VIP.
3. **Traduction** : le site est seulement en français, 21 langues sont voulues.
4. **Support** : e-mail, chat en direct et WhatsApp.
5. **Plateforme de trading** : Match-Trader à étudier d'abord, puis MetaTrader 5, cTrader, TradeLocker. Un contrat demande une société.
6. **Paiement** : prestataire spécialisé à trouver. Stripe interdit le « funded prop trading ».
7. **Société** : dernière étape.
8. **Mise en ligne** : nom de domaine et hébergement.

Les points 1 à 3 peuvent avancer sans société.

## Avant l'ouverture

- Le nom doit encore être vérifié auprès de l'INPI et des registres.
- Un avocat doit donner son avis écrit sur l'offre, le concours, le VIP et tous les textes de `site/legal.html`.
