package build

import (
	"regexp"
	"slices"
	"strings"
)

// The PHP preset: FrankenPHP serves the pages, a web server with PHP inside, in a single process. The frameworks need nothing
// of their own but the folder their pages are in.

// phpExtensions are those the usual applications expect and that PHP does not come with. What composer.json asks for on top of
// them is added.
const phpExtensions = "bcmath exif gd intl mysqli opcache pcntl pdo_mysql pdo_pgsql redis zip"

// phpMissing prints the extensions the project and its packages ask for and that the image does not have.
const phpMissing = `foreach (["composer.json", "composer.lock"] as $f) {
  $c = is_file($f) ? json_decode(file_get_contents($f), true) : [];
  foreach (array_merge([$c], $c["packages"] ?? []) as $p) foreach ($p["require"] ?? [] as $n => $v)
    if (str_starts_with($n, "ext-") && !extension_loaded($e = strtr(substr($n, 4), "-", "_")) && $e !== "zend_opcache") $all[$e] = 1;
}
echo implode(" ", array_keys($all ?? []));`

// phpServe is the command that serves the pages, for a start command that does something first.
const phpServe = "keelson-serve"

// phpRoots are the folders the pages of a framework are in: Laravel and Symfony, Drupal and Yii, CakePHP, Bedrock and others.
var phpRoots = []string{"public", "web", "webroot", "public_html", "htdocs", "www"}

// phpRootRe is what the name of the folder of the pages may hold: it is written in the configuration of the server.
var phpRootRe = regexp.MustCompile(`^[\w][\w./-]*$`)

// phpRoot is the folder the pages are in, "" for the root of the project.
func (in presetInput) phpRoot() (string, error) {
	if dir := strings.Trim(strings.TrimPrefix(in.Build.OutputDir, "./"), "/"); dir != "" {
		if dir == "." {
			return "", nil
		}
		if !phpRootRe.MatchString(dir) || slices.Contains(strings.Split(dir, "/"), "..") {
			return "", archiveErr("output_dir %q is not a folder of the project", in.Build.OutputDir)
		}
		return dir, nil
	}
	if !in.Root["index.php"] {
		for _, dir := range phpRoots {
			if in.Root[dir] {
				return dir, nil
			}
		}
	}
	return "", nil
}

// php writes the image of a PHP project. Both stages have the same extensions, which take a while to build: they come first, and
// the next project finds them made.
func (in presetInput) php(d *dockerfileWriter) error {
	b := in.Build
	root, err := in.phpRoot()
	if err != nil {
		return err
	}
	laravel := in.Root["artisan"]

	d.line("FROM dunglas/frankenphp:1-php%s AS base", b.PHPVersion())
	// The server is run by a user who may not take the privilege its file asks for, and /app holds a sample page.
	d.run("apt-get update && apt-get install -y --no-install-recommends tini && rm -rf /var/lib/apt/lists/* /app/public && setcap -r /usr/local/bin/frankenphp && useradd --uid 1000 --create-home app")
	d.run("install-php-extensions " + phpExtensions)
	// The one of the base image asks for the figures of its server, which are off, and a worker has none.
	d.line("HEALTHCHECK NONE")
	d.line("WORKDIR /app")
	composer := in.Root["composer.json"]
	manifests := []string{}
	for _, name := range []string{"composer.json", "composer.lock", "symfony.lock", "auth.json"} {
		if in.Root[name] {
			manifests = append(manifests, name)
		}
	}
	if composer {
		d.exec("COPY", append(slices.DeleteFunc(slices.Clone(manifests), func(n string) bool { return n == "auth.json" }), "/tmp/composer/")...)
		d.exec("RUN", "sh", "-c", `cd /tmp/composer && missing=$(php -r "$0") && if [ -n "$missing" ]; then install-php-extensions $missing; fi && rm -rf /tmp/composer`, phpMissing)
	}
	switch {
	case laravel:
		d.line("ENV APP_ENV=production")
	case in.Root["symfony.lock"]:
		d.line("ENV APP_ENV=prod")
	}

	d.line("FROM base AS build")
	d.run("apt-get update && apt-get install -y --no-install-recommends git unzip")
	d.line("COPY --from=composer:2 /usr/bin/composer /usr/local/bin/composer")
	d.line("ENV COMPOSER_ALLOW_SUPERUSER=1 COMPOSER_NO_INTERACTION=1")
	const install = "composer install --no-dev --prefer-dist --no-progress --optimize-autoloader"
	if composer && b.Install == "" {
		d.exec("COPY", append(manifests, "./")...)
		// A package that is in the repository is not there yet: what fails here is said by the installation that follows.
		d.run("composer install --no-dev --prefer-dist --no-progress --no-scripts --no-autoloader || echo 'keelson: trying again once the source is there'")
	}
	in.copySource(d)
	if laravel {
		d.run("mkdir -p bootstrap/cache storage/app/public storage/logs storage/framework/cache/data storage/framework/sessions storage/framework/views; [ -e public/storage ] || [ -L public/storage ] || ln -s ../storage/app/public public/storage")
	}
	switch {
	case b.Install != "":
		d.run(b.Install)
	case composer:
		d.run(install)
	}
	// Style sheets and scripts, which a build may ask PHP for: Node.js joins PHP here, and leaves nothing in the image that runs.
	if in.Root["package.json"] {
		d.line("COPY --from=node:%s-slim /usr/local/ /usr/local/", b.NodeVersion())
		pm := in.packageManager()
		in.addBun(d, pm, "slim")
		if pm.corepack {
			d.line("ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0")
			d.run(corepackSetup)
		}
		build := b.BuildCommand
		if build == "" {
			build = pm.run + "build"
		}
		d.run(`if ` + hasBuildScript + `; then ` + pm.install + " && " + build + " && rm -rf node_modules; fi")
	} else if b.BuildCommand != "" {
		d.run(b.BuildCommand)
	}

	d.line("FROM base")
	d.line("ENV PORT=%d XDG_CONFIG_HOME=/tmp XDG_DATA_HOME=/tmp", in.port())
	if laravel {
		d.line("ENV LOG_CHANNEL=stderr")
	}
	in.healthEnv(d)
	d.run(`cp "$PHP_INI_DIR/php.ini-production" "$PHP_INI_DIR/php.ini"; chown app:app /app`)
	d.writeFile(phpServerConf(root), "/etc/keelson.Caddyfile", "true")
	d.writeFile([]string{
		"expose_php = Off", "memory_limit = 256M", "post_max_size = 64M", "upload_max_filesize = 64M", "variables_order = EGPCS",
		"log_errors = On", "error_log = /dev/stderr", "auto_prepend_file = /usr/local/etc/keelson.php",
	}, "/usr/local/etc/php/conf.d/zz-keelson.ini", "true")
	// The proxy ends TLS: a program told the page came over HTTP would write its links, and its cookies, for HTTP.
	d.writeFile([]string{`<?php if (($_SERVER["HTTP_X_FORWARDED_PROTO"] ?? "") === "https") { $_SERVER["HTTPS"] = "on"; $_SERVER["SERVER_PORT"] = "443"; }`}, "/usr/local/etc/keelson.php", "true")
	d.writeFile([]string{"#!/bin/sh", "exec frankenphp run --config /etc/keelson.Caddyfile --adapter caddyfile"}, "/usr/local/bin/"+phpServe, "chmod 755 /usr/local/bin/"+phpServe)
	d.line("COPY --from=build --chown=app:app /app /app")
	start := b.Start
	if start == "" {
		start = phpServe
	}
	in.serverTail(d, "app", "/usr/bin/tini", start, phpChecks)
	return nil
}

// phpServerConf is the configuration of the web server. Nothing hidden is served; of a project whose pages are at its root,
// neither are its packages and the files that are not pages.
func phpServerConf(root string) []string {
	hidden := "\t\tpath */.*"
	if root == "" {
		hidden += " /Dockerfile* /vendor/* /node_modules/* /composer.* /package*.json *.sql *.sqlite *.sqlite3 *.db *.log *.sh *.yaml *.yml"
	}
	return []string{
		"{", "\tadmin off", "\tauto_https off", "\tpersist_config off", "\tskip_install_trust",
		"\tlog {", "\t\tlevel WARN", "\t}",
		"\tservers {", "\t\tprotocols h1", "\t\ttrusted_proxies static private_ranges", "\t}", "\tfrankenphp", "}", "",
		":{$PORT} {", "\troot * \"/app/" + root + `"`,
		"\t@hidden {", hidden, "\t\tnot path /.well-known/*", "\t}", "\trespond @hidden 404",
		"\tencode zstd br gzip", "\tphp_server", "}",
	}
}
