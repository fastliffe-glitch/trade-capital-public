# Mise en ligne

Rien n'est en ligne aujourd'hui. Ce guide installe tout sur une machine : HTTPS, API, tâches de fond, PostgreSQL et sauvegardes.

## Les trois environnements

| | Développement | Test en ligne (`staging`) | Production |
| --- | --- | --- | --- |
| Où | Votre ordinateur | Un serveur, sous-domaine à part | Un autre serveur |
| Paiement | Bac à sable | Bac à sable ou Stripe test | **Aucun**, refusé au démarrage |
| E-mails | Fichiers dans `backend/.mails` | SMTP | SMTP |
| Moteurs de recherche | Sans objet | Bloqués | Permis |

Ne partagez jamais une base ou un secret entre deux environnements.

## Installer

Il faut une machine Linux avec Docker (4 cœurs et 8 Go conviennent), un domaine qui pointe vers elle, et les ports 80 et 443 ouverts. Fermez tous les autres, sauf SSH.

```
git clone -b production/platform-foundation https://github.com/fastliffe-glitch/trade-capital-public.git
cd trade-capital-public
deploy/init.sh staging test.votre-domaine.fr
nano deploy/.env          # SMTP_URL, MAIL_FROM, ADMIN_ALERT_EMAIL
deploy/deploy.sh
```

`init.sh` crée tous les secrets. **Copiez `BACKUP_SECRET` dans un gestionnaire de mots de passe** : sans lui, les sauvegardes sont illisibles.

`deploy.sh` construit les images, sauvegarde la base, applique les migrations, démarre et attend que tout réponde. Le certificat HTTPS est demandé et renouvelé tout seul.

Dans la suite, `dc` veut dire, depuis le dossier `deploy` :

```
export TAG=$(git rev-parse --short HEAD)
alias dc='docker compose --env-file .env'
```

### Premier administrateur

La personne s'inscrit sur le site, vérifie son e-mail et active la double authentification dans son profil. Puis :

```
dc exec api node dist/cli/set-role.js adresse@exemple.fr admin
```

## Mettre à jour et revenir en arrière

```
git pull && deploy/deploy.sh
TAG=ab12cd3 deploy/deploy.sh retour     # relance une ancienne version
```

Le retour ne touche pas à la base. Une migration doit donc toujours rester lisible par la version précédente : ajouter d'abord, retirer plus tard.

## Sauvegardes

Le service `backup` travaille toutes les 24 heures. Il copie la base, la chiffre (AES-256-GCM), **la restaure dans une base temporaire et compare le nombre de lignes de chaque table**. Il garde 30 jours. Le résultat est visible dans l'administration, et une alerte part si rien n'a réussi en 26 heures.

**À faire absolument** : copier le dossier des sauvegardes sur un autre fournisseur. Mettez `BACKUP_VOLUME=/srv/sauvegardes` (dossier appartenant à l'utilisateur 70), puis envoyez-le chaque jour avec `rclone` ou `restic`. Une sauvegarde qui reste sur la machine disparaît avec elle.

### Restaurer après une panne totale

Sur une machine neuve, avec le même `deploy/.env` et le fichier de sauvegarde dans le volume :

```
dc up -d --wait db
dc run --rm backup node dist/cli/backup.js restaurer /sauvegardes/NOM_DU_FICHIER
dc up -d --wait
```

La commande refuse une base qui n'est pas vide, un fichier modifié ou un mauvais secret. Refaites cet exercice tous les trois mois.

Au pire, 24 heures de données sont perdues. Pour des ventes réelles, il faudra une base gérée avec restauration à la minute près.

## Site de test sur un Mac, sans serveur loué

```
git clone -b production/platform-foundation https://github.com/fastliffe-glitch/trade-capital-public.git ~/trade-capital-serveur
cd ~/trade-capital-serveur
brew install cloudflared
node deploy/mac/serveur.mjs
```

La commande installe PostgreSQL dans le dossier du projet, démarre le site et affiche une adresse `trycloudflare.com`. Ctrl+C arrête tout. Les données restent pour la fois suivante. Il faut Node.js 22 ou plus récent.

- L'adresse change à chaque lancement et Cloudflare la réserve aux essais. Une adresse fixe demande un domaine.
- Le site s'arrête si le Mac s'éteint, se met en veille capot fermé ou perd internet.
- Les e-mails restent dans `.serveur/mails` tant que `MAIL_PROVIDER=smtp`, `SMTP_URL` et `MAIL_FROM` ne sont pas dans `.serveur/reglages.env`.
- Ce lanceur ne fait aucune sauvegarde et refuse le mode production. Ne l'utilisez pas pour de vrais clients.

## Surveiller

| Adresse | Ce qu'elle dit |
| --- | --- |
| `/health/live` | Le serveur répond |
| `/health/ready` | La base répond aussi |
| `/health/worker` | Les tâches de fond ont travaillé depuis moins de 5 minutes |

Branchez un service extérieur (UptimeRobot, Better Stack ou autre) sur les deux dernières, toutes les minutes, avec une alerte par téléphone. L'application envoie aussi ses propres alertes à `ADMIN_ALERT_EMAIL` : e-mails bloqués, plateforme muette, remboursement en attente, sauvegarde absente, tâche en échec.

## Journaux

Tous les services écrivent en JSON. `dc logs -f api worker` les lit ensemble. Chaque service garde 200 Mo au plus. Pour les garder hors de la machine, installez l'agent du service choisi, qui lit les journaux de Docker. Ils contiennent des adresses IP : limitez leur durée.

## Changer les secrets

| Secret | Comment |
| --- | --- |
| `APP_SECRETS` | Mettre la nouvelle clé **devant** l'ancienne, séparées par une virgule. `dc up -d`, puis `dc exec api node dist/cli/rotate-secrets.js`. Retirer ensuite l'ancienne, puis `dc up -d` |
| `DB_APP_PASSWORD` | `dc exec db psql -U trade_capital_owner trade_capital`, puis `\password trade_capital_app`. Mettre la même valeur dans `.env`, puis `dc up -d` |
| `DB_OWNER_PASSWORD` | Pareil, avec `trade_capital_owner` |
| `BACKUP_SECRET` | Changer la valeur et garder l'ancienne tant que ses sauvegardes existent |
| SMTP, Stripe, TradeLocker | Créer la nouvelle clé chez le fournisseur, la mettre dans `.env`, `dc up -d`, puis supprimer l'ancienne |
| `SIMULATOR_SEED` | Ne pas changer tant que des essais sont ouverts : les prix sauteraient |

Une fois par trimestre, et aussitôt si une personne quitte l'équipe ou si une fuite est possible.

## Plus de clients

Mesuré sur une machine de 4 cœurs qui faisait aussi tourner la base et le test : voir `PRODUCTION_CHECKLIST.md`. Pour grandir, déplacez d'abord PostgreSQL sur une base gérée. Lancer plusieurs API demande de sortir les limites de requêtes de la mémoire.
