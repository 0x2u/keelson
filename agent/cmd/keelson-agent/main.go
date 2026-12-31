// Command keelson-agent runs on a managed server. `run` is the agent: it reads the server's configuration (server.yaml and
// projects.d), deploys what the projects describe and serves the HTTP API, directly or over a connection it opens to the
// dashboard. The other commands check the configuration offline (`config validate`, `config show`, `capabilities`), check
// the machine (`doctor`, `notify-test`), set the agent up (`install`, `uninstall`, `connect`) or look at Docker (`ps`,
// `logs`, `stats`).
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"os"
	"os/signal"
	"syscall"
	"text/tabwriter"
	"time"
	_ "time/tzdata" // job schedules name time zones: embed the database so a minimal host works

	"github.com/0x2u/keelson/agent/internal/docker"
)

// version is set at build time with -ldflags "-X main.version=...".
var version = "dev"

// Where an installed agent keeps its configuration, and the directory `run` and the commands that read the
// configuration look at unless told otherwise. The installer makes it writable by the agent's account: the agent replaces
// the files it edits by renaming new ones over them.
const defaultConfigDir = "/etc/keelson/config"

// Exit codes.
const (
	exitRefused = 1 // the configuration is invalid, or the check failed
	exitUsage   = 2
)

const usage = `keelson-agent: agent for Keelson

Usage:
  keelson-agent run [flags]              run the agent: deploy what the configuration describes and serve the HTTP API;
                                         --relay-file also dials out to a dashboard
  keelson-agent config validate [--config-dir DIR] [--format text|json|github] [--strict]
                                         check the files offline, with the file and line of each problem (exit 1 if invalid)
  keelson-agent config show [--config-dir DIR] [--format yaml|json]
                                         print what the configuration makes this server run: every service of every
                                         environment, with the environment's changes applied
  keelson-agent capabilities [--format text|json]
                                         what the schema can express and what this agent runs (I) or only reserves (R)
  keelson-agent doctor [--config-dir DIR] [--data-dir DIR] [--relay-file FILE] [--deploy-secret-file FILE]
                                         check this machine: Docker, the configuration, the connections projects use, disk,
                                         Caddy, the deploy secret, privileges, the dashboard
  keelson-agent notify-test [--config-dir DIR] [--data-dir DIR]
                                         send a test message on every notification channel
  keelson-agent connect [CONNECTION-STRING]
                                         connect this machine to a dashboard as a build machine (no port is opened)
  keelson-agent ps [-a]                  list containers
  keelson-agent logs [-f] [-n N] NAME    print container logs
  keelson-agent stats NAME               stream container resource usage
  keelson-agent install --connect STRING|--dashboard URL --code CODE [--name NAME]
                                         (root) set this server up and connect it OUT to the dashboard: systemd, no port, no certificates
  keelson-agent install --upgrade        (root) replace the installed agent with this binary, keeping how it was set up
  keelson-agent install --host HOST      set the agent up on this server for a dashboard that reaches it (systemd, TLS, secrets); prints the bundle
  keelson-agent apply-update             (root, started by the keelson-agent-update systemd unit) install the binary the agent
                                         received from the dashboard, with a return to the previous version if it fails
  keelson-agent sync-host                (root, started by systemd) write the credentials a rotation changed into
                                         /etc/keelson and renew the server certificate when it is near its end
  keelson-agent restart-host             (root, started by the keelson-agent-restart systemd unit) restart this server, as
                                         planned from the dashboard
  keelson-agent enroll-code [--ttl 15m]  (root) print a one-time enrolment string to paste into the dashboard's Add server
  keelson-agent uninstall [--purge [--purge-operator-files]] [--dry-run]   remove the agent from this server (the services keep running)
  keelson-agent version

Run a subcommand with -h for its flags.
`

func main() {
	if len(os.Args) < 2 {
		fmt.Fprint(os.Stderr, usage)
		os.Exit(2)
	}
	cmd, args := os.Args[1], os.Args[2:]

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	var err error
	switch cmd {
	case "run":
		err = run(ctx, args)
	case "connect":
		err = connectCmd(ctx, args)
	case "ps":
		err = ps(ctx, args)
	case "logs":
		err = logs(ctx, args)
	case "stats":
		err = stats(ctx, args)
	case "notify-test":
		err = notifyTest(ctx, args)
	case "doctor":
		err = doctorCmd(ctx, args)
	case "config":
		err = configCmd(ctx, args)
	case "capabilities":
		err = capabilitiesCmd(args, os.Stdout)
	case "install":
		err = installCmd(ctx, args)
	case "apply-update":
		err = applyUpdateCmd(ctx, args)
	case "sync-host":
		err = syncHostCmd(args)
	case "restart-host":
		err = restartHostCmd(args)
	case "enroll-code":
		err = enrollCodeCmd(ctx, args)
	case "uninstall":
		err = uninstallCmd(ctx, args)
	// Hidden: what the backups and restores of a sqlite or volume database, and the database explorer, run in their
	// throwaway container.
	case "sqlite-snapshot":
		err = sqliteSnapshotCmd(ctx, args, os.Stdout)
	case "sqlite-check":
		err = sqliteCheckCmd(ctx, args, os.Stdout)
	case "sqlite-explore":
		err = sqliteExploreCmd(ctx, args, os.Stdout)
	case "sqlite-restore":
		err = sqliteRestoreCmd(ctx, args, os.Stdout)
	case "volume-snapshot":
		err = volumeSnapshotCmd(ctx, args, os.Stdout)
	case "volume-measure":
		err = volumeMeasureCmd(ctx, args, os.Stdout)
	case "volume-restore":
		err = volumeRestoreCmd(ctx, args, os.Stdout)
	case "version":
		fmt.Println(version)
	case "-h", "--help", "help":
		fmt.Print(usage)
	default:
		fmt.Fprintf(os.Stderr, "unknown command %q\n\n%s", cmd, usage)
		os.Exit(2)
	}
	if err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return
		}
		var exit *exitError
		if errors.As(err, &exit) {
			if exit.err != nil {
				fmt.Fprintln(os.Stderr, "error:", exit.err)
			}
			os.Exit(exit.code)
		}
		fmt.Fprintln(os.Stderr, "error:", err)
		os.Exit(1)
	}
}

// exitError makes main exit with a given code (and print err when it is not nil).
type exitError struct {
	code int
	err  error
}

func (e *exitError) Error() string {
	if e.err == nil {
		return ""
	}
	return e.err.Error()
}

func (e *exitError) Unwrap() error { return e.err }

func env(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func newFlags(name string) (*flag.FlagSet, *string) {
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	socket := fs.String("docker-socket", env("KEELSON_DOCKER_SOCKET", detectSocket("", false).path), "path of the Docker engine unix socket (default /var/run/docker.sock; when it does not exist, the one $DOCKER_HOST or Docker Desktop names)")
	return fs, socket
}

func isLoopback(addr string) bool {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		return false
	}
	if host == "localhost" {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func ps(ctx context.Context, args []string) error {
	fs, socket := newFlags("ps")
	all := fs.Bool("a", false, "include stopped containers")
	if err := fs.Parse(args); err != nil {
		return err
	}
	list, err := docker.New(*socket).ListContainers(ctx, *all)
	if err != nil {
		return err
	}
	tw := tabwriter.NewWriter(os.Stdout, 0, 4, 2, ' ', 0)
	fmt.Fprintln(tw, "ID\tNAME\tIMAGE\tSTATE\tSTATUS")
	for _, c := range list {
		fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\n", short(c.ID), c.Name, c.Image, c.State, c.Status)
	}
	return tw.Flush()
}

func short(id string) string {
	if len(id) > 12 {
		return id[:12]
	}
	return id
}

func logs(ctx context.Context, args []string) error {
	fs, socket := newFlags("logs")
	follow := fs.Bool("f", false, "follow new output")
	tail := fs.String("n", "100", `number of lines from the end, or "all"`)
	if err := fs.Parse(args); err != nil {
		return err
	}
	if fs.NArg() != 1 {
		return errors.New("usage: keelson-agent logs [-f] [-n N] NAME")
	}
	err := docker.New(*socket).Logs(ctx, fs.Arg(0), docker.LogOptions{Follow: *follow, Tail: *tail},
		func(l docker.LogLine) error {
			var out io.Writer = os.Stdout
			if l.Stream == "stderr" {
				out = os.Stderr
			}
			_, err := fmt.Fprintf(out, "%s %s\n", l.Time.Format(time.RFC3339), l.Line)
			return err
		})
	if ctx.Err() != nil {
		return nil // interrupted by the user
	}
	return err
}

func stats(ctx context.Context, args []string) error {
	fs, socket := newFlags("stats")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if fs.NArg() != 1 {
		return errors.New("usage: keelson-agent stats NAME")
	}
	fmt.Printf("%-10s %8s %22s %8s\n", "TIME", "CPU%", "MEM", "MEM%")
	err := docker.New(*socket).Stats(ctx, fs.Arg(0), func(s docker.Stats) error {
		fmt.Printf("%-10s %7.1f%% %10s / %-9s %7.1f%%\n", s.Time.Format("15:04:05"), s.CPUPercent, human(s.MemUsage), human(s.MemLimit), s.MemPercent)
		return nil
	})
	if ctx.Err() != nil {
		return nil
	}
	return err
}

func human(b uint64) string {
	const unit = 1024
	if b < unit {
		return fmt.Sprintf("%dB", b)
	}
	div, exp := uint64(unit), 0
	for n := b / unit; n >= unit; n /= unit {
		div *= unit
		exp++
	}
	return fmt.Sprintf("%.1f%ciB", float64(b)/float64(div), "KMGTPE"[exp])
}
