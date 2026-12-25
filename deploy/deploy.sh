#!/bin/sh
# Met en ligne la version présente dans ce dossier. Peut être relancé sans risque.
#   deploy/deploy.sh            construit, sauvegarde, migre, démarre
#   TAG=ab12cd3 deploy/deploy.sh retour     relance une ancienne image, sans toucher à la base
set -eu
cd "$(dirname "$0")"
[ -f .env ] || { echo "Lancez d'abord : deploy/init.sh staging|production domaine" >&2; exit 1; }
TAG=${TAG:-$(git rev-parse --short HEAD)}
export TAG
dc() { docker compose --env-file .env "$@"; }

if [ "${1:-}" = retour ]; then
  docker image inspect "trade-capital-app:$TAG" "trade-capital-backup:$TAG" > /dev/null
  dc up -d --no-build --wait --remove-orphans
  echo "Version $TAG relancée."
  exit
fi

dc build api backup
dc up -d --wait db
dc run --rm backup node dist/cli/backup.js une
dc run --rm migrate
dc up -d --wait --remove-orphans
echo "Version $TAG en ligne."
