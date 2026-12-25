# Sécurité

Une faille ? Ne l'écrivez pas dans une « issue » publique. Utilisez l'onglet **Security** du dépôt, puis « Report a vulnerability ». L'option doit d'abord être activée dans les réglages du dépôt.

## Protections en place

| Sujet | Protection |
| --- | --- |
| Mots de passe | Argon2id, 12 caractères au moins, mots de passe trop simples refusés |
| Sessions | Jeton aléatoire dans un cookie `HttpOnly`, `Secure` et `SameSite`. La base garde seulement son empreinte. 7 jours au plus, 8 heures pour l'équipe |
| Équipe | Double authentification obligatoire en ligne. Droits relus dans la base à chaque demande |
| Séparation | Un client ne voit que ses données. Un compte d'un autre répond « introuvable ». Chaque route de l'API est testée avec chaque rôle |
| Demandes d'un autre site | Origine contrôlée sur toute modification, CORS limité |
| Attaques par essais | Limites par adresse IP et par compte, plus strictes sur la connexion et l'inscription |
| Injection | Requêtes paramétrées, texte toujours échappé dans les pages, politique de contenu stricte |
| Paiement | Le prix vient du serveur. Seule une confirmation signée ouvre un compte, une seule fois même si elle arrive dix fois |
| Règles | Calculées par le serveur. Le navigateur envoie seulement un ordre |
| Journal | Ajout seul, protégé par la base. L'application n'a pas les droits pour lever cette protection |
| Équipe et argent | Une personne ne peut pas traiter sa propre demande. L'application ne lance aucun virement |
| Export CSV | Les cellules qui commencent par `=` ou `+` sont neutralisées |
| Machine | Images sans droits d'administrateur, en lecture seule. La base n'est pas joignable depuis Internet |
| Sauvegardes | Chiffrées, et refusées si un seul octet a changé |

## Agents automatiques

Quatre agents au plus. Chacun a une liste fermée de permissions, un budget mensuel et un journal. Tous sont **arrêtés** à l'installation.

- Risques, fraude et analyse suivent des règles fixes, sans modèle d'IA. Ils lisent et signalent.
- Support est prévu avec un modèle d'IA, qui n'est pas relié. Il ne pourra que proposer une réponse, envoyée après accord.
- Aucun agent n'a de permission sur les paiements, les remboursements ou les versements.
- Un bouton d'arrêt d'urgence bloque tout.

## Secrets

Ils vivent dans `backend/.env` ou `deploy/.env`, ignorés par Git. Les exemples du dépôt ne contiennent aucune vraie valeur. En ligne, le serveur refuse de démarrer avec une valeur d'exemple. Pour les changer : `DEPLOYMENT.md`.

**Si un secret arrive sur GitHub**, changez-le tout de suite chez le fournisseur. Effacer le fichier ne suffit pas, car l'historique le garde.

## Limites connues

- Aucun audit par une personne extérieure.
- Les limites de requêtes sont en mémoire : elles repartent à zéro au redémarrage.
- Le client ne peut pas encore exporter ou effacer ses données seul.
- Les polices viennent de Google, qui reçoit l'adresse IP du visiteur.
- La durée de conservation des adresses IP est à fixer avec l'avocat.
- Pas de codes de secours pour la double authentification. Une personne bloquée écrit au support, et un administrateur la réinitialise en ligne de commande après contrôle.
- Le prix du simulateur est calculé à partir d'une graine secrète. Il sert aux essais, jamais à un compte payé.
