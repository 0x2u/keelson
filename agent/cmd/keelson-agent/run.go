package main

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/pem"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/0x2u/keelson/agent/internal/api"
	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/credentials"
	"github.com/0x2u/keelson/agent/internal/enroll"
	"github.com/0x2u/keelson/agent/internal/install"
	"github.com/0x2u/keelson/agent/internal/notify"
	"github.com/0x2u/keelson/agent/internal/relay"
	"github.com/0x2u/keelson/agent/internal/restart"
	"github.com/0x2u/keelson/agent/internal/selfupdate"
	"github.com/0x2u/keelson/agent/internal/store"
)

// run is the agent: it starts what the configuration describes and serves the API on a listener, over a connection it
// opens to the dashboard, or both, until it is told to stop.
func run(ctx context.Context, args []string) error {
	fs, socket := newFlags("run")
	listen := fs.String("listen", env("KEELSON_LISTEN", "127.0.0.1:7070"), "address to listen on")
	tokenFile := fs.String("token-file", env("KEELSON_TOKEN_FILE", ""), "file holding the API token (or set KEELSON_TOKEN)")
	certFile := fs.String("tls-cert", env("KEELSON_TLS_CERT", ""), "TLS certificate (PEM)")
	keyFile := fs.String("tls-key", env("KEELSON_TLS_KEY", ""), "TLS private key (PEM)")
	clientCA := fs.String("tls-client-ca", env("KEELSON_TLS_CLIENT_CA", ""), "CA (PEM) that must have signed client certificates: enables mTLS")
	insecure := fs.Bool("allow-insecure-http", false, "allow a non-loopback listen address without TLS")
	configDir := fs.String("config-dir", env("KEELSON_CONFIG_DIR", defaultConfigDir), "directory of the configuration: server.yaml and projects.d")
	dataDir := fs.String("data-dir", env("KEELSON_DATA_DIR", "/var/lib/keelson"), "directory for the agent's database, secrets and versions")
	secretFile := fs.String("deploy-secret-file", env("KEELSON_DEPLOY_SECRET_FILE", ""), "file holding the HMAC secret that signs write requests (or set KEELSON_DEPLOY_SECRET)")
	enrollDir := fs.String("enroll-dir", env("KEELSON_ENROLL_DIR", "/etc/keelson/enroll"), "directory of pending enrolment codes (see enroll-code): enrolment is on whenever mutual TLS is; empty turns it off")
	relayFile := fs.String("relay-file", env("KEELSON_RELAY_FILE", ""), "relay.json (see install --connect): also connect out to the dashboard and serve it, over that connection, what the listener serves. With --listen=\"\" the agent has no listener at all")
	updateUnit := fs.String("update-unit", env("KEELSON_UPDATE_UNIT", "/etc/systemd/system/"+selfupdate.PathUnit), "path unit of the host's updater: the agent offers to update itself (PUT /v2/server/update) only when this file exists; empty turns it off")
	restartUnit := fs.String("restart-unit", env("KEELSON_RESTART_UNIT", "/etc/systemd/system/"+restart.PathUnit), "path unit that restarts the machine: the agent offers to do it (PUT /v2/server/restart) only when this file exists; empty turns it off")
	if err := fs.Parse(args); err != nil {
		return err
	}

	log := slog.New(slog.NewTextHandler(os.Stderr, nil))

	token, err := loadSecret(*tokenFile, "KEELSON_TOKEN", "API token", "--token-file", log)
	if err != nil {
		return err
	}

	useTLS := *certFile != "" || *keyFile != ""
	if useTLS && (*certFile == "" || *keyFile == "") {
		return errors.New("--tls-cert and --tls-key must be set together")
	}
	if *clientCA != "" && !useTLS {
		return errors.New("--tls-client-ca requires --tls-cert and --tls-key")
	}
	switch {
	case *listen == "" && *relayFile == "":
		return errors.New(`--listen "" turns the listener off, which leaves the agent unreachable unless it dials out: give --relay-file as well`)
	case *listen == "" && useTLS:
		return errors.New(`--tls-cert and --tls-key are for a listener: there is none with --listen ""`)
	case *listen != "" && !useTLS && !isLoopback(*listen) && !*insecure:
		return fmt.Errorf("refusing to serve plain HTTP on %s: use TLS, listen on a loopback address, or pass --allow-insecure-http", *listen)
	}
	// The file is read before anything starts, so that one that cannot be used stops the agent with its name.
	var dash machine
	if *relayFile != "" {
		if dash, err = readMachine(*relayFile); err != nil {
			return err
		}
	}
	secret, err := loadSecret(*secretFile, "KEELSON_DEPLOY_SECRET", "deploy secret", "--deploy-secret-file", log)
	if err != nil {
		return err
	}

	// What a rotation replaced wins over the files.
	creds, err := credentials.Open(*dataDir, credentials.Set{Token: token, DeploySecret: secret, RelayCredential: dash.Credential}, nil)
	if err != nil {
		return err
	}
	cur := creds.Current()
	// Before anything starts: a credential the API would refuse must not be found out once the engine runs.
	if err := api.CheckCredentials(cur.Token, cur.DeploySecret); err != nil {
		return err
	}

	// The background work ends with the context; it is cancelled before the state is closed, so that nothing of it runs on a
	// closed database.
	ctx, cancel := context.WithCancel(ctx)
	stk, err := startStack(ctx, stackConfig{socket: *socket, configDir: *configDir, dataDir: *dataDir, secret: cur.DeploySecret, version: version, restartUnit: *restartUnit, log: log})
	if err != nil {
		cancel()
		return err
	}
	defer stk.close()
	defer cancel()
	stk.background(func() { snapshotLoop(ctx, stk.st, filepath.Join(*dataDir, "snapshots"), log) })

	deps := stk.apiDeps()
	deps.Credentials = creds
	deps.UpdateUnit = *updateUnit
	var enrolment *enroll.Service
	deps.OnRotated = func() {
		stk.sec.SetDeploySecret([]byte(creds.Current().DeploySecret))
		if enrolment != nil {
			// A code made before would hand out the credentials the rotation just made.
			enrolment.Drop()
		}
	}

	// The client CA is read once: it verifies client certificates and is what a redeemed enrolment code hands out.
	var clientCAPEM []byte
	if *clientCA != "" {
		if clientCAPEM, err = os.ReadFile(*clientCA); err != nil {
			return err
		}
		deps.RequireClientCert = true
		if *enrollDir != "" {
			enrolment, err = enroll.New(enroll.Options{
				Dir: *enrollDir, CAPEM: string(clientCAPEM), Ledger: stk.st, Log: log,
				Secrets: func() (string, string) {
					c := creds.Current()
					return c.Token, c.DeploySecret
				},
			})
			if err != nil {
				return err
			}
			deps.Enroller = enrolment
			go enrolment.Run(ctx, time.Minute)
			log.Info("enrolment is on: codes are read from", "dir", *enrollDir)
		}
	}
	var served *serverCert
	if *listen != "" && useTLS {
		if served, err = loadServerCert(*certFile, *keyFile); err != nil {
			return err
		}
		served.failed = func(err error) {
			log.Warn("the TLS certificate changed and cannot be read: the previous one is still served", "err", err)
		}
		served.renewed = func(c *x509.Certificate) {
			ends := c.NotAfter.UTC().Format("2006-01-02")
			log.Info("serving a new TLS certificate", "ends", ends)
			if err := stk.st.AddAudit(context.WithoutCancel(ctx), store.AuditEntry{
				At: time.Now().UTC(), Actor: "agent", Method: "-", Path: "/v2/server", Action: "certificates.renew", Status: http.StatusOK,
				Detail: "the server certificate was renewed, it ends " + ends,
			}); err != nil {
				log.Error("record audit entry", "err", err)
			}
		}
		deps.Certificates = certificateExpiry(served, clientCAPEM)
	}

	handler, err := api.New(deps)
	if err != nil {
		return err
	}

	// Whatever ends first, a listener that failed or a dashboard that will not take this server back, ends the process
	// the same way: the relay stops first (it lets the requests it is answering finish), then the rest drains as ever.
	errc := make(chan error, 2)

	var srv *http.Server
	if *listen != "" {
		srv = &http.Server{
			Handler:           handler,
			ReadHeaderTimeout: 10 * time.Second,
			IdleTimeout:       60 * time.Second,
			// Streams end with the process: request contexts derive from ctx.
			BaseContext: func(net.Listener) context.Context { return ctx },
		}
		if useTLS {
			srv.TLSConfig = &tls.Config{MinVersion: tls.VersionTLS13}
			if *clientCA != "" {
				// With enrolment the handshake accepts a client without a certificate so that it can redeem a code;
				// the API refuses it everywhere else.
				if srv.TLSConfig, err = api.ServerTLSConfig(clientCAPEM, deps.Enroller != nil, creds.ClientRoots); err != nil {
					return fmt.Errorf("%s: %w", *clientCA, err)
				}
			}
			srv.TLSConfig.GetCertificate = served.get
		}

		ln, err := net.Listen("tcp", *listen)
		if err != nil {
			return err
		}
		// Idle sockets must not starve the API: a cap on open connections and, for TLS, a deadline on the handshake.
		ln = capListener(ln, maxConns)
		if useTLS {
			srv.ConnState = handshakeDeadline(tlsHandshakeTimeout)
		}
		log.Info("keelson-agent listening", "addr", ln.Addr().String(), "tls", useTLS, "mtls", *clientCA != "", "enrolment", deps.Enroller != nil, "version", version)
		go func() {
			if useTLS {
				errc <- srv.ServeTLS(ln, "", "")
			} else {
				errc <- srv.Serve(ln)
			}
		}()
	}

	// The same handler answers the dashboard's requests over the outbound connection: same paths, same authentication,
	// the whole stack. The audit log records "relay" as the peer.
	relayCtx, stopRelay := context.WithCancel(ctx)
	defer stopRelay()
	relayDone := make(chan struct{})
	if *relayFile != "" {
		log.Info("keelson-agent connecting out", "dashboard", dash.Dashboard, "name", dash.Name, "version", version, "listener", srv != nil)
		// A link that stays down is an event like any other: the agent keeps its channels when the dashboard is away.
		link := notify.NewLinkWatcher(notify.DashboardDownAfter, stk.notifier.Emit, log)
		defer link.Stop()
		go func() {
			defer close(relayDone)
			err := relay.Run(relayCtx, relay.Options{
				Dashboard: dash.Dashboard, Candidates: creds.RelayCandidates, Accepted: creds.RelayAccepted, Name: dash.Name, Handler: handler,
				Logf:   func(format string, a ...any) { log.Info(fmt.Sprintf(format, a...), "relay", dash.Dashboard) },
				OnUp:   link.Connected,
				OnDown: link.Disconnected,
			})
			if err != nil {
				errc <- relayStopped(err)
			}
		}()
	} else {
		close(relayDone)
	}

	var runErr error
	select {
	case runErr = <-errc:
	case <-ctx.Done():
	}
	log.Info("shutting down")
	stopRelay()
	<-relayDone
	stk.beginShutdown()
	if srv != nil {
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := srv.Shutdown(shutdownCtx); err != nil {
			_ = srv.Close()
		}
	}
	stk.drain(log)
	return runErr
}

// relayStopped says what an end of the relay that is not a shutdown means for the process. When the dashboard does not
// know this server any more, or another process took its place, starting again would be refused again: the exit status
// tells the connected unit not to restart (see install.ExitStopRestarting) instead of hammering the dashboard.
func relayStopped(err error) error {
	if errors.Is(err, relay.ErrRevoked) {
		err = fmt.Errorf("%w. A server installed with `install --connect` is removed with `keelson-agent uninstall` and connected again with a new code", err)
	}
	return &exitError{install.ExitStopRestarting, err}
}

// certificateExpiry tells /v2/info when the certificate served now, and the authority the clients are checked against (the
// server's own), end.
func certificateExpiry(served *serverCert, caPEM []byte) func() *apitypes.CertificateExpiry {
	var caEnds *time.Time
	if block, _ := pem.Decode(caPEM); block != nil {
		if ca, err := x509.ParseCertificate(block.Bytes); err == nil {
			caEnds = &ca.NotAfter
		}
	}
	return func() *apitypes.CertificateExpiry {
		return &apitypes.CertificateExpiry{ServerNotAfter: &served.current().Leaf.NotAfter, CANotAfter: caEnds}
	}
}

// loadSecret reads a secret from a file, or from an environment variable. A file is preferred: environment variables
// show up in process listings.
func loadSecret(file, envName, what, flagName string, log *slog.Logger) (string, error) {
	if file == "" {
		if t := strings.TrimSpace(os.Getenv(envName)); t != "" {
			return t, nil
		}
		return "", fmt.Errorf("no %s: set %s or %s", what, flagName, envName)
	}
	// The install writes them 0640, root's and readable by the agent's group: only more than that is worth a warning.
	if fi, err := os.Stat(file); err == nil && fi.Mode().Perm()&0o037 != 0 {
		log.Warn("secret file is accessible by other users; chmod 640 it", "what", what, "file", file, "mode", fi.Mode().Perm().String())
	}
	b, err := os.ReadFile(file)
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(b)), nil
}
