package docker

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
)

// maxExecOutput bounds what Exec keeps of a command's output: a probe's answer is a line, never megabytes.
const maxExecOutput = 4 << 10

// Exec runs cmd in a running container, without a shell and without a terminal, waits for it and returns its exit code
// with the end of what it printed (stdout and stderr together, at most a few KiB). ctx bounds the wait.
func (a *Admin) Exec(ctx context.Context, id string, cmd []string) (exitCode int, output string, err error) {
	if err := checkID(id); err != nil {
		return 0, "", err
	}
	if len(cmd) == 0 {
		return 0, "", fmt.Errorf("docker: exec needs a command")
	}
	create, err := json.Marshal(map[string]any{"AttachStdout": true, "AttachStderr": true, "Cmd": cmd})
	if err != nil {
		return 0, "", err
	}
	jsonHeader := map[string]string{"Content-Type": "application/json"}
	resp, err := request(ctx, a.hc, http.MethodPost, "/containers/"+url.PathEscape(id)+"/exec", nil, bytes.NewReader(create), jsonHeader)
	if err != nil {
		return 0, "", err
	}
	var made struct {
		ID string `json:"Id"`
	}
	err = json.NewDecoder(resp.Body).Decode(&made)
	resp.Body.Close()
	if err != nil {
		return 0, "", err
	}

	start, _ := json.Marshal(map[string]any{"Detach": false, "Tty": false})
	resp, err = request(ctx, a.hc, http.MethodPost, "/exec/"+made.ID+"/start", nil, bytes.NewReader(start), jsonHeader)
	if err != nil {
		return 0, "", err
	}
	var out []byte // only the end is kept
	err = demux(resp.Body, func(_ string, p []byte) error {
		out = append(out, p...)
		if len(out) > 2*maxExecOutput {
			out = append(out[:0], out[len(out)-maxExecOutput:]...)
		}
		return nil
	})
	resp.Body.Close()
	if err != nil {
		return 0, "", err
	}

	var state struct {
		ExitCode int  `json:"ExitCode"`
		Running  bool `json:"Running"`
	}
	if err := a.getJSON(ctx, "/exec/"+made.ID+"/json", nil, &state); err != nil {
		return 0, "", err
	}
	text := strings.TrimSpace(string(out))
	if len(text) > maxExecOutput {
		text = text[len(text)-maxExecOutput:]
	}
	return state.ExitCode, text, nil
}
