FROM golang:alpine AS build
RUN ["sh","-c","apk add --no-cache build-base git"]
ENV GOTOOLCHAIN=auto GOFLAGS=-buildvcs=false
WORKDIR /app
COPY ["go.mod","go.sum","./"]
RUN ["sh","-c","go mod download"]
COPY . .
ARG A
RUN ["sh","-c","if [ \"$(go list -f '{{.Name}}' . 2>/dev/null)\" = main ]; then main=.; else main=$(go list -f '{{if eq .Name \"main\"}}{{.ImportPath}}{{end}}' ./...); fi; if [ \"$(echo \"$main\" | grep -c .)\" != 1 ]; then printf 'keelson: this module has not one program but these:\\n%s\\nset build_command: go build -o /out/app ./cmd/NAME\\n' \"$main\" >&2; exit 1; fi; go build -trimpath -ldflags=-s -o /out/app \"$main\""]
FROM alpine
RUN ["sh","-c","apk add --no-cache ca-certificates tini tzdata && adduser -D -u 1000 app"]
ENV PORT=3000
ENV HEALTH_PATH="/"
WORKDIR /app
RUN ["sh","-c","chown app:app /app"]
COPY --from=build --chown=app:app /app /app
COPY --from=build /out/ /usr/local/bin/
USER app
EXPOSE 3000
HEALTHCHECK --interval=5s --timeout=3s --start-period=10s --retries=3 CMD wget -qO- http://127.0.0.1:$PORT${HEALTH_PATH:-/} >/dev/null || exit 1
STOPSIGNAL SIGTERM
ENTRYPOINT ["/sbin/tini", "-g", "--"]
CMD ["sh","-c","app"]
