# Image unique de l'API, du worker et des migrations. À construire depuis la racine du dépôt :
#   docker build -f deploy/Dockerfile --target app .
FROM node:22-alpine AS build
WORKDIR /app/backend
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY backend/tsconfig.json backend/tsconfig.build.json ./
COPY backend/src ./src
RUN npm run build && npm prune --omit=dev --no-audit --no-fund

FROM node:22-alpine AS app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 SITE_DIR=/app/site
WORKDIR /app/backend
COPY --from=build /app/backend/node_modules ./node_modules
COPY --from=build /app/backend/dist ./dist
COPY backend/package.json ./
COPY backend/migrations ./migrations
COPY site /app/site
USER node
EXPOSE 3000
CMD ["node", "dist/server.js"]

# Sauvegardes : les outils PostgreSQL de la même version que la base, avec Node pour le chiffrement.
FROM postgres:16-alpine AS backup
COPY --from=app /usr/local/bin/node /usr/local/bin/node
COPY --from=app /usr/lib/libstdc++.so.6 /usr/lib/libgcc_s.so.1 /usr/lib/
COPY --from=app /app/backend /app/backend
ENV NODE_ENV=production BACKUP_DIR=/sauvegardes
WORKDIR /app/backend
RUN mkdir -p /sauvegardes && chown postgres:postgres /sauvegardes
USER postgres
ENTRYPOINT []
CMD ["node", "dist/cli/backup.js", "boucle"]
