FROM dunglas/frankenphp:1-php8.4 AS base
RUN ["sh","-c","apt-get update && apt-get install -y --no-install-recommends tini && rm -rf /var/lib/apt/lists/* /app/public && setcap -r /usr/local/bin/frankenphp && useradd --uid 1000 --create-home app"]
RUN ["sh","-c","install-php-extensions bcmath exif gd intl mysqli opcache pcntl pdo_mysql pdo_pgsql redis zip"]
HEALTHCHECK NONE
WORKDIR /app
COPY ["composer.json","composer.lock","/tmp/composer/"]
RUN ["sh","-c","cd /tmp/composer && missing=$(php -r \"$0\") && if [ -n \"$missing\" ]; then install-php-extensions $missing; fi && rm -rf /tmp/composer","foreach ([\"composer.json\", \"composer.lock\"] as $f) {\n  $c = is_file($f) ? json_decode(file_get_contents($f), true) : [];\n  foreach (array_merge([$c], $c[\"packages\"] ?? []) as $p) foreach ($p[\"require\"] ?? [] as $n => $v)\n    if (str_starts_with($n, \"ext-\") && !extension_loaded($e = strtr(substr($n, 4), \"-\", \"_\")) && $e !== \"zend_opcache\") $all[$e] = 1;\n}\necho implode(\" \", array_keys($all ?? []));"]
ENV APP_ENV=production
FROM base AS build
RUN ["sh","-c","apt-get update && apt-get install -y --no-install-recommends git unzip"]
COPY --from=composer:2 /usr/bin/composer /usr/local/bin/composer
ENV COMPOSER_ALLOW_SUPERUSER=1 COMPOSER_NO_INTERACTION=1
COPY ["composer.json","composer.lock","./"]
RUN ["sh","-c","composer install --no-dev --prefer-dist --no-progress --no-scripts --no-autoloader || echo 'keelson: trying again once the source is there'"]
COPY . .
ARG A
RUN ["sh","-c","mkdir -p bootstrap/cache storage/app/public storage/logs storage/framework/cache/data storage/framework/sessions storage/framework/views; [ -e public/storage ] || [ -L public/storage ] || ln -s ../storage/app/public public/storage"]
RUN ["sh","-c","composer install --no-dev --prefer-dist --no-progress --optimize-autoloader"]
COPY --from=node:22-slim /usr/local/ /usr/local/
RUN ["sh","-c","if node -e 'const s=require(\"./package.json\").scripts||{};process.exit(s.build?0:1)'; then npm ci && npm run build && rm -rf node_modules; fi"]
FROM base
ENV PORT=3000 XDG_CONFIG_HOME=/tmp XDG_DATA_HOME=/tmp
ENV LOG_CHANNEL=stderr
ENV HEALTH_PATH="/up"
RUN ["sh","-c","cp \"$PHP_INI_DIR/php.ini-production\" \"$PHP_INI_DIR/php.ini\"; chown app:app /app"]
RUN printf '%s\n' \
  '{' \
  '	admin off' \
  '	auto_https off' \
  '	persist_config off' \
  '	skip_install_trust' \
  '	log {' \
  '		level WARN' \
  '	}' \
  '	servers {' \
  '		protocols h1' \
  '		trusted_proxies static private_ranges' \
  '	}' \
  '	frankenphp' \
  '}' \
  '' \
  ':{$PORT} {' \
  '	root * "/app/public"' \
  '	@hidden {' \
  '		path */.*' \
  '		not path /.well-known/*' \
  '	}' \
  '	respond @hidden 404' \
  '	encode zstd br gzip' \
  '	php_server' \
  '}' \
  > /etc/keelson.Caddyfile && true
RUN printf '%s\n' \
  'expose_php = Off' \
  'memory_limit = 256M' \
  'post_max_size = 64M' \
  'upload_max_filesize = 64M' \
  'variables_order = EGPCS' \
  'log_errors = On' \
  'error_log = /dev/stderr' \
  'auto_prepend_file = /usr/local/etc/keelson.php' \
  > /usr/local/etc/php/conf.d/zz-keelson.ini && true
RUN printf '%s\n' \
  '<?php if (($_SERVER["HTTP_X_FORWARDED_PROTO"] ?? "") === "https") { $_SERVER["HTTPS"] = "on"; $_SERVER["SERVER_PORT"] = "443"; }' \
  > /usr/local/etc/keelson.php && true
RUN printf '%s\n' \
  '#!/bin/sh' \
  'exec frankenphp run --config /etc/keelson.Caddyfile --adapter caddyfile' \
  > /usr/local/bin/keelson-serve && chmod 755 /usr/local/bin/keelson-serve
COPY --from=build --chown=app:app /app /app
RUN ["sh","-c","mkdir -p /data /opt/kept storage/app; for p in storage/app; do up=$(dirname \"$p\"); mkdir -p \"$up\" \"/opt/kept/$up\"; if [ -e \"$p\" ]; then mv \"$p\" \"/opt/kept/$p\"; fi; ln -s \"/data/$p\" \"$p\"; chown app:app \"$up\"; done; chown -R app:app /data /opt/kept"]
RUN printf '%s\n' \
  '#!/bin/sh' \
  'lost() { echo "keelson: $(id -un) cannot write in /data, so $p cannot be kept: check who owns the files of the volume" >&2; exit 1; }' \
  'for p in storage/app; do' \
  '  mkdir -p "$(dirname "/data/$p")" || lost' \
  '  if [ ! -e "/data/$p" ] && [ -e "/opt/kept/$p" ]; then cp -a "/opt/kept/$p" "/data/$p" || lost; fi' \
  'done' \
  'exec "$@"' \
  > /usr/local/bin/keelson-keep && chmod 755 /usr/local/bin/keelson-keep
USER app
EXPOSE 3000
HEALTHCHECK --interval=5s --timeout=3s --start-period=10s --retries=3 CMD curl -fsS -o /dev/null http://127.0.0.1:$PORT${HEALTH_PATH:-/} || exit 1
STOPSIGNAL SIGTERM
ENTRYPOINT ["/usr/bin/tini", "-g", "--", "/usr/local/bin/keelson-keep"]
CMD ["sh","-c","keelson-serve"]
