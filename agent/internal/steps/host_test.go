package steps

import (
	"os"
	"strings"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

func hostStep(argv ...string) model.Step {
	return model.Step{Name: "h", Action: model.Action{Host: argv}}
}

func TestAHostStepRunsWithoutAShellAndWithTheIdentityOfTheDeployment(t *testing.T) {
	t.Setenv("KEELSON_AGENT_TOKEN", "the-agents-own-secret")
	ws := t.TempDir()
	r := newRunner(t, Deps{Engine: &fakeEngine{}})
	req := request(hostStep("sh", "-c", `pwd; echo "$KEELSON_PROJECT/$KEELSON_SERVICE@$KEELSON_ENV $KEELSON_DEPLOYMENT $KEELSON_VERSION $KEELSON_STEP $FOO"; echo "agent token: [$KEELSON_AGENT_TOKEN]"`))
	req.Workspace, req.Env = ws, map[string]string{"FOO": "bar-baz-1"}
	out, err := run(t, r, req)
	if err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
	mustContain(t, out, ws, "shop/web@staging d1 v9 h [redacted]", "agent token: []")
	mustNotContain(t, out, "the-agents-own-secret")

	// No shell: an argument is never interpreted.
	req = request(hostStep("echo", "$HOME;", "id"))
	out, err = run(t, r, req)
	if err != nil || strings.TrimSpace(out[strings.Index(out, "\n")+1:]) != "$HOME; id" {
		t.Errorf("%v\n%q", err, out)
	}
}

func TestAHostStepFailsWithItsExitStatusAndIsScrubbed(t *testing.T) {
	r := newRunner(t, Deps{Engine: &fakeEngine{}})
	req := request(hostStep("sh", "-c", "echo $TOKEN >&2; exit 4"))
	req.Env = map[string]string{"TOKEN": "tok-123456789"}
	out, err := run(t, r, req)
	if err == nil || err.Error() != "exit status 4" {
		t.Errorf("got %v", err)
	}
	mustContain(t, out, "[redacted]")
	mustNotContain(t, out, "tok-123456789")

	if _, err := run(t, r, request(hostStep("/nonexistent/binary"))); err == nil {
		t.Error("a command that cannot start fails")
	}
}

func TestAHostStepIsKilledWithItsChildrenOnTimeout(t *testing.T) {
	marker := t.TempDir() + "/survivor"
	st := hostStep("sh", "-c", "(sleep 1; echo alive > "+marker+") & sleep 30")
	st.Timeout = dur(100 * time.Millisecond)
	start := time.Now()
	_, err := run(t, newRunner(t, Deps{Engine: &fakeEngine{}}), request(st))
	if err == nil || err.Error() != "timed out after 100ms" {
		t.Fatalf("got %v", err)
	}
	if time.Since(start) > 5*time.Second {
		t.Error("the timeout did not stop the step")
	}
	time.Sleep(1300 * time.Millisecond)
	if _, err := os.Stat(marker); err == nil {
		t.Error("a process the step started outlived its timeout")
	}
}

func TestAHostStepIsRetriedOnFailure(t *testing.T) {
	flag := t.TempDir() + "/once"
	st := hostStep("sh", "-c", "if [ -e "+flag+" ]; then echo second; else touch "+flag+"; exit 1; fi")
	st.Retry = &model.Retry{Attempts: 2}
	out, err := run(t, newRunner(t, Deps{Engine: &fakeEngine{}}), request(st))
	if err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
	mustContain(t, out, "attempt 1 of 2 failed: exit status 1", "second")
}
