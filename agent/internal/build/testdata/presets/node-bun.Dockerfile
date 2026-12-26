FROM node:22-alpine AS build
COPY --from=oven/bun:1-alpine /usr/local/bin/bun /usr/local/bin/bun
RUN ["sh","-c","ln -sf bun /usr/local/bin/bunx"]
WORKDIR /app
COPY ["package.json","bun.lock","./"]
RUN ["sh","-c","bun install --frozen-lockfile"]
COPY . .
RUN ["sh","-c","if node -e 'const s=require(\"./package.json\").scripts||{};process.exit(s.build?0:1)'; then bun run build; fi"]
FROM node:22-alpine
RUN ["sh","-c","apk add --no-cache tini"]
COPY --from=oven/bun:1-alpine /usr/local/bin/bun /usr/local/bin/bun
RUN ["sh","-c","ln -sf bun /usr/local/bin/bunx"]
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0
WORKDIR /app
RUN ["sh","-c","chown node:node /app"]
COPY --from=build --chown=node:node /app /app
USER node
EXPOSE 3000
HEALTHCHECK --interval=5s --timeout=3s --start-period=10s --retries=3 CMD wget -qO- http://127.0.0.1:$PORT${HEALTH_PATH:-/} >/dev/null || exit 1
STOPSIGNAL SIGTERM
ENTRYPOINT ["/sbin/tini", "-g", "--"]
CMD ["sh","-c","bun start"]
