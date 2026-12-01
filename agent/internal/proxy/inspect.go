package proxy

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"reflect"
	"time"
)

// inspectTimeout bounds the read of what the proxy serves: an unreachable admin API must not hang the page.
const inspectTimeout = 5 * time.Second

// Inspection is what the driver generates for a Desired, next to what Caddy serves at this moment. It is read-only:
// nothing is applied.
type Inspection struct {
	// Where is the Caddy admin API.
	Where string `json:"where"`
	// Routes says what each vhost rule answers with.
	Routes []RouteView `json:"routes"`
	// Generated is the Caddy routes the agent produces for the Desired, in JSON.
	Generated string `json:"generated"`
	// Config is the whole configuration Apply would load (the routes above plus the listener and the certificates), which
	// is what a server about to hand its ports over needs to load the moment they are free.
	Config string `json:"config,omitempty"`
	// InSync tells whether Caddy serves exactly Generated. Nil when that could not be read; LiveError says why.
	InSync    *bool  `json:"in_sync,omitempty"`
	LiveError string `json:"live_error,omitempty"`
}

// Inspect generates the Caddy routes for d and compares what the agent owns of the live server (routes, trusted
// proxies, error routes, certificate bindings) with it, read from the admin API.
func (c *Caddy) Inspect(ctx context.Context, d Desired) Inspection {
	out := Inspection{Where: d.Platform.admin(), Routes: Describe(d)}
	if err := d.check(); err != nil {
		out.LiveError = "the configuration cannot be generated: " + err.Error()
		return out
	}
	want := caddyServer(d)
	pretty, _ := json.MarshalIndent(want["routes"], "", "  ")
	full, _ := json.MarshalIndent(buildConfig(d), "", "  ")
	out.Generated, out.Config = string(pretty), string(full)

	ctx, cancel := context.WithTimeout(ctx, inspectTimeout)
	defer cancel()
	have, err := c.liveServer(ctx, d.Platform)
	if err != nil {
		out.LiveError = err.Error()
		return out
	}
	// Both sides are normalised through JSON: the comparison is about content, not key order or number types.
	var a, b map[string]any
	wantJSON, _ := json.Marshal(want)
	same := json.Unmarshal(wantJSON, &a) == nil && json.Unmarshal(have, &b) == nil
	for _, k := range serverKeys {
		// Nothing loaded is the same as no routes: an empty list and a missing key agree.
		if !reflect.DeepEqual(emptyIsNil(a[k]), emptyIsNil(b[k])) {
			same = false
		}
	}
	out.InSync = &same
	return out
}

// Drifted tells whether Caddy answers and serves something other than what Apply would push for d: it was restarted
// with an empty configuration, or changed behind the agent's back. False when it cannot be read.
func (c *Caddy) Drifted(ctx context.Context, d Desired) bool {
	in := c.Inspect(ctx, d)
	return in.InSync != nil && !*in.InSync
}

func emptyIsNil(v any) any {
	if l, ok := v.([]any); ok && len(l) == 0 {
		return nil
	}
	return v
}

func (c *Caddy) liveServer(ctx context.Context, p Platform) ([]byte, error) {
	url := p.admin() + "/config/apps/http/servers/" + serverName
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	resp, err := c.hc.Do(req)
	if err != nil {
		return nil, fmt.Errorf("caddy admin API: %w", err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if resp.StatusCode/100 != 2 {
		// Caddy answers an unset path with an error: nothing of ours is being served yet.
		return []byte("null"), nil
	}
	return body, nil
}
