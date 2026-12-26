FROM node:22-alpine AS build
WORKDIR /app
COPY ["package.json","package-lock.json","./"]
RUN ["sh","-c","npm ci"]
COPY . .
RUN ["sh","-c","if node -e 'const s=require(\"./package.json\").scripts||{};process.exit(s.build?0:1)'; then npm run build; fi"]
FROM node:22-alpine
RUN ["sh","-c","apk add --no-cache tini"]
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0
WORKDIR /app
RUN ["sh","-c","chown node:node /app"]
COPY --from=build --chown=node:node /app /app
RUN ["sh","-c","mkdir -p /data /opt/kept uploads; for p in uploads data/app.db; do up=$(dirname \"$p\"); mkdir -p \"$up\" \"/opt/kept/$up\"; if [ -e \"$p\" ]; then mv \"$p\" \"/opt/kept/$p\"; fi; ln -s \"/data/$p\" \"$p\"; chown node:node \"$up\"; done; chown -R node:node /data /opt/kept"]
RUN printf '%s\n' \
  '#!/bin/sh' \
  'lost() { echo "keelson: $(id -un) cannot write in /data, so $p cannot be kept: check who owns the files of the volume" >&2; exit 1; }' \
  'for p in uploads data/app.db; do' \
  '  mkdir -p "$(dirname "/data/$p")" || lost' \
  '  if [ ! -e "/data/$p" ] && [ -e "/opt/kept/$p" ]; then cp -a "/opt/kept/$p" "/data/$p" || lost; fi' \
  'done' \
  'exec "$@"' \
  > /usr/local/bin/keelson-keep && chmod 755 /usr/local/bin/keelson-keep
USER node
EXPOSE 3000
HEALTHCHECK --interval=5s --timeout=3s --start-period=10s --retries=3 CMD wget -qO- http://127.0.0.1:$PORT${HEALTH_PATH:-/} >/dev/null || exit 1
STOPSIGNAL SIGTERM
ENTRYPOINT ["/sbin/tini", "-g", "--", "/usr/local/bin/keelson-keep"]
CMD ["sh","-c","npm start"]
