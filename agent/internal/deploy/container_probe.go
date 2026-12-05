package deploy

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
)

// target is where a container listens, as the host sees it.
type target struct {
	name string
	// hostPort is the host port of the port the service listens on, 0 when it listens on none.
	hostPort int
	// ports maps the published container ports to host ports.
	ports map[int]int
	// hostNet is true for a container on the host network: its ports are the host's.
	hostNet bool
}

// hostPortOf is the host port of a container port: 0 asks for the service's own.
func (t target) hostPortOf(containerPort int) int {
	switch {
	case containerPort == 0:
		return t.hostPort
	case t.hostNet:
		return containerPort
	}
	return t.ports[containerPort]
}

// pollEvery is the time between two looks at a container: the health block's interval, else the engine's.
func (e *Engine) pollEvery(h *model.Health) time.Duration {
	if h != nil && h.Interval != nil {
		return h.Interval.Std()
	}
	return e.PollEvery
}

// waitStable waits until the container is fit to be probed. With a HEALTHCHECK in the image that means "healthy"; without
// one (or with `health: {none: true}`, which ignores it) it means "has kept running for stable_after". A container that
// exits, restarts or turns unhealthy fails at once. look is told, at every look that does not fail, what it found.
func (e *Engine) waitStable(ctx context.Context, h *model.Health, name string, look func(what string)) error {
	ignoreImage := h.Probe().Kind == model.ProbeNone
	deadline := e.now().Add(h.Wait())
	var healthySince time.Time
	for {
		det, err := e.eng.Inspect(ctx, name)
		if err != nil {
			return err
		}
		st := det.State
		switch {
		case st.Restarting:
			return fmt.Errorf("container is restarting in a loop (exit code %d)", st.ExitCode)
		case !st.Running:
			return fmt.Errorf("container exited with code %d", st.ExitCode)
		case !ignoreImage && st.Health == "unhealthy":
			return errors.New("container reported unhealthy")
		case !ignoreImage && st.Health == "healthy":
			// An image with a HEALTHCHECK counts at its first healthy report, unless the file sets stable_after: it has to
			// stay healthy that long.
			if !h.StableAfterSet() {
				look("healthy")
				return nil
			}
			if healthySince.IsZero() {
				healthySince = e.now()
			}
			held := e.now().Sub(healthySince)
			if held >= h.Stable() {
				look(fmt.Sprintf("healthy for %s", h.Stable()))
				return nil
			}
			look(fmt.Sprintf("healthy for %s of %s", held.Round(time.Second), h.Stable()))
		case !ignoreImage && st.Health != "":
			look("the image's health check says " + st.Health)
		case st.StartedAt != nil:
			// A container found long up (adopted, or a slow first look) is said to be up stable_after, not for how long.
			up := e.now().Sub(*st.StartedAt)
			if up >= h.Stable() {
				look(fmt.Sprintf("running for %s", h.Stable()))
				return nil
			}
			look(fmt.Sprintf("running for %s of %s", up.Round(time.Second), h.Stable()))
		}
		if !e.now().Before(deadline) {
			return fmt.Errorf("container not healthy after %s", h.Wait())
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(e.pollEvery(h)):
		}
	}
}

// probe runs the health probe of the service against the new container until it passes or the health timeout ends. The
// container-level checks (alive, stable, the image's HEALTHCHECK) have passed already; this is the probe the file asks
// for: an HTTP request, a TCP connection, a command in the container. A probe of another kind has nothing more to ask.
// With `retries`, that many failures in a row end the wait before the timeout.
func (e *Engine) probe(ctx context.Context, r *Run, t target) error {
	h := r.Container().Run.HealthSpec()
	p := h.Probe()
	var attempt func(context.Context) error
	var what string
	switch p.Kind {
	case model.ProbeHTTP:
		port := t.hostPortOf(p.Port)
		if port == 0 {
			return fmt.Errorf("the health probe asks port %d, which the container does not publish", p.Port)
		}
		url := fmt.Sprintf("http://127.0.0.1:%d%s", port, p.Path)
		what = url
		attempt = func(ctx context.Context) error { return e.httpCheck(ctx, url, p.Status) }
	case model.ProbeTCP:
		port := t.hostPortOf(p.Port)
		if port == 0 {
			return fmt.Errorf("the health probe asks port %d, which the container does not publish", p.Port)
		}
		addr := net.JoinHostPort("127.0.0.1", strconv.Itoa(port))
		what = "tcp " + addr
		attempt = func(ctx context.Context) error {
			d := net.Dialer{Timeout: probeTimeout}
			conn, err := d.DialContext(ctx, "tcp", addr)
			if err != nil {
				return err
			}
			return conn.Close()
		}
	case model.ProbeExec:
		what = fmt.Sprintf("%v in the container", p.Command)
		attempt = func(ctx context.Context) error {
			code, out, err := e.eng.Exec(ctx, t.name, p.Command)
			switch {
			case err != nil:
				return err
			case code != 0:
				if out != "" {
					return fmt.Errorf("exit code %d: %s", code, out)
				}
				return fmt.Errorf("exit code %d", code)
			}
			return nil
		}
	default:
		return nil
	}

	// The probe is the last check of the new container's health (startNew planned it); it is named once its address is known.
	checks := r.Detail.Rollout.Health.Checks
	c := &checks[len(checks)-1]
	c.Name, c.Status = what, apitypes.RolloutRunning
	deadline := e.now().Add(h.Wait())
	failures := 0
	var last error
	for {
		actx, cancel := context.WithTimeout(ctx, probeTimeout)
		err := attempt(actx)
		cancel()
		if err == nil {
			r.looked(c, apitypes.RolloutPassed, "passes")
			r.Log.Info("health check %s passes", what)
			return nil
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		r.looked(c, apitypes.RolloutRunning, err.Error())
		r.rolloutProgress()
		last = err
		failures++
		if (h != nil && h.Retries != nil && failures >= *h.Retries) || !e.now().Before(deadline) {
			return fmt.Errorf("health check %s: %w", what, last)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(e.pollEvery(h)):
		}
	}
}

// httpCheck requests url once: status 0 accepts any 2xx, another wants exactly it.
func (e *Engine) httpCheck(ctx context.Context, url string, status int) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	resp, err := e.http.Do(req)
	if err != nil {
		return err
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 1<<16))
	resp.Body.Close()
	switch {
	case status == 0 && resp.StatusCode/100 == 2, status != 0 && resp.StatusCode == status:
		return nil
	case status != 0:
		return fmt.Errorf("answered %d, wanted %d", resp.StatusCode, status)
	}
	return fmt.Errorf("answered %d", resp.StatusCode)
}

// targetOf reads where a running container listens. hostPort is the port chosen for it on the host network (0 for a
// container with its own network: the engine's random port is read back).
func (e *Engine) targetOf(ctx context.Context, name string, run *model.Run, hostPort int) (target, error) {
	det, err := e.eng.Inspect(ctx, name)
	if err != nil {
		return target{}, err
	}
	t := target{name: name, hostPort: hostPort, hostNet: run != nil && run.Network == "host", ports: map[int]int{}}
	for _, p := range det.Ports {
		if p.Type == "tcp" && p.PublicPort != 0 {
			t.ports[int(p.PrivatePort)] = int(p.PublicPort)
		}
	}
	if port := containerPortOf(run); t.hostPort == 0 && port > 0 {
		t.hostPort = t.ports[port]
	}
	return t, nil
}

func containerPortOf(run *model.Run) int {
	if run == nil {
		return 0
	}
	return run.Port.Container
}

// containerRunning says whether a container exists and is running, with its detail.
func (e *Engine) containerRunning(ctx context.Context, name string) (*docker.Detail, bool) {
	det, err := e.eng.Inspect(ctx, name)
	if err != nil {
		return nil, false
	}
	return det, det.State.Running
}
