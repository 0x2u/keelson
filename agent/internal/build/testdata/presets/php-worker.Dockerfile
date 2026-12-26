FROM dunglas/frankenphp:1-php8.4 AS base
RUN ["sh","-c","apt-get update && apt-get install -y --no-install-recommends tini && rm -rf /var/lib/apt/lists/* /app/public && setcap -r /usr/local/bin/frankenphp && useradd --uid 1000 --create-home app"]
RUN ["sh","-c","install-php-extensions bcmath exif gd intl mysqli opcache pcntl pdo_mysql pdo_pgsql redis zip"]
HEALTHCHECK NONE
WORKDIR /app
COPY ["composer.json","/tmp/composer/"]
RUN ["sh","-c","cd /tmp/composer && missing=$(php -r \"$0\") && if [ -n \"$missing\" ]; then install-php-extensions $missing; fi && rm -rf /tmp/composer","foreach ([\"composer.json\", \"composer.lock\"] as $f) {\n  $c = is_file($f) ? json_decode(file_get_contents($f), true) : [];\n  foreach (array_merge([$c], $c[\"packages\"] ?? []) as $p) foreach ($p[\"require\"] ?? [] as $n => $v)\n    if (str_starts_with($n, \"ext-\") && !extension_loaded($e = strtr(substr($n, 4), \"-\", \"_\")) && $e !== \"zend_opcache\") $all[$e] = 1;\n}\necho implode(\" \", array_keys($all ?? []));"]
ENV APP_ENV=production
FROM base AS build
RUN ["sh","-c","apt-get update && apt-get install -y --no-install-recommends git unzip"]
COPY --from=composer:2 /usr/bin/composer /usr/local/bin/composer
ENV COMPOSER_ALLOW_SUPERUSER=1 COMPOSER_NO_INTERACTION=1
COPY ["composer.json","./"]
RUN ["sh","-c","composer install --no-dev --prefer-dist --no-progress --no-scripts --no-autoloader || echo 'keelson: trying again once the source is there'"]
COPY . .
RUN ["sh","-c","mkdir -p bootstrap/cache storage/app/public storage/logs storage/framework/cache/data storage/framework/sessions storage/framework/views; [ -e public/storage ] || [ -L public/storage ] || ln -s ../storage/app/public public/storage"]
RUN ["sh","-c","composer install --no-dev --prefer-dist --no-progress --optimize-autoloader"]
FROM base
ENV PORT=3000 XDG_CONFIG_HOME=/tmp XDG_DATA_HOME=/tmp
ENV LOG_CHANNEL=stderr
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
  '	root * "/app/site/pages"' \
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
USER app
EXPOSE 3000
STOPSIGNAL SIGTERM
ENTRYPOINT ["/usr/bin/tini", "-g", "--"]
CMD ["sh","-c","php artisan queue:work"]
