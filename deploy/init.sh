#!/bin/sh
# Crée deploy/.env avec des secrets neufs. Usage : deploy/init.sh staging test.exemple.fr
set -eu
cd "$(dirname "$0")"
kind=${1:-}; domain=${2:-}
case "$kind" in staging | production) ;; *) echo "Usage : deploy/init.sh staging|production domaine" >&2; exit 1 ;; esac
[ -n "$domain" ] || { echo "Le domaine manque." >&2; exit 1; }
[ ! -e .env ] || { echo "deploy/.env existe déjà : rien n'a été changé." >&2; exit 1; }
secret() { od -An -N32 -tx1 /dev/urandom | tr -d ' \n'; }
umask 077
sed -e "s|^DOMAIN=.*|DOMAIN=$domain|" \
  -e "s|^DB_OWNER_PASSWORD=.*|DB_OWNER_PASSWORD=$(secret)|" \
  -e "s|^DB_APP_PASSWORD=.*|DB_APP_PASSWORD=$(secret)|" \
  -e "s|^APP_SECRETS=.*|APP_SECRETS=$(secret)|" \
  -e "s|^SIMULATOR_SEED=.*|SIMULATOR_SEED=$(secret)|" \
  -e "s|^BACKUP_SECRET=.*|BACKUP_SECRET=$(secret)|" "$kind.env.example" > .env
echo "deploy/.env créé. À compléter : SMTP_URL, MAIL_FROM et ADMIN_ALERT_EMAIL."
echo "Gardez BACKUP_SECRET ailleurs aussi, dans un gestionnaire de mots de passe : sans lui, aucune sauvegarde ne peut être lue."
