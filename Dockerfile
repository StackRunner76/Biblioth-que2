# Étape 1 : tests + construction du site statique
FROM node:22-alpine AS build
WORKDIR /app
COPY . .
RUN node --test "packages/core/test/**/*.test.js" "server/test/**/*.test.js" && node scripts/build.mjs

# Étape 2 : serveur Node (site + API) ; la bibliothèque est enregistrée dans /data/biblio.json
FROM node:22-alpine
WORKDIR /app
ENV PORT=8080 HOST=0.0.0.0 DATA_DIR=/data DIST_DIR=/app/dist
COPY --from=build /app/server/server.mjs ./server/server.mjs
COPY --from=build /app/dist ./dist
RUN mkdir -p /data
VOLUME /data
EXPOSE 8080 8443
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:8080/api/health >/dev/null || exit 1
CMD ["node", "server/server.mjs"]
