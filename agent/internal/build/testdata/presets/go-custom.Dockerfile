FROM golang:alpine AS build
RUN ["sh","-c","apk add --no-cache build-base git"]
ENV GOTOOLCHAIN=auto GOFLAGS=-buildvcs=false
WORKDIR /app
COPY . .
RUN ["sh","-c","go build -o /out/app ./cmd/api"]
FROM alpine
RUN ["sh","-c","apk add --no-cache ca-certificates tini tzdata && adduser -D -u 1000 app"]
ENV PORT=3000
WORKDIR /app
RUN ["sh","-c","chown app:app /app"]
COPY --from=build --chown=app:app /app /app
COPY --from=build /out/ /usr/local/bin/
USER app
EXPOSE 3000
HEALTHCHECK --interval=5s --timeout=3s --start-period=10s --retries=3 CMD nc -z 127.0.0.1 9000 || exit 1
STOPSIGNAL SIGTERM
ENTRYPOINT ["/sbin/tini", "-g", "--"]
CMD ["sh","-c","app serve"]
