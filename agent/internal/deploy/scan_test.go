package deploy

import (
	"context"
	"errors"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/imagescan"
	"github.com/0x2u/keelson/agent/internal/store"
)

// fakeScanner answers every image with one report, or with an error. on, when set, runs as it is asked.
type fakeScanner struct {
	mu    sync.Mutex
	asked []string
	rep   imagescan.Report
	err   error
	on    func(ctx context.Context) error
}

func (f *fakeScanner) Check(ctx context.Context, _, name string) (imagescan.Report, error) {
	f.mu.Lock()
	f.asked = append(f.asked, name)
	rep, err, on := f.rep, f.err, f.on
	f.mu.Unlock()
	if on != nil {
		if err := on(ctx); err != nil {
			return imagescan.Report{}, err
		}
	}
	return rep, err
}

func (f *fakeScanner) calls() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.asked)
}

func found(findings ...imagescan.Finding) imagescan.Report {
	r := imagescan.Report{Found: map[imagescan.Severity]int{}, Fixable: map[imagescan.Severity]int{}, Findings: findings, DatabaseAt: time.Date(2026, 12, 24, 19, 0, 0, 0, time.UTC)}
	for _, f := range findings {
		r.Found[f.Severity]++
		if f.Fixed != "" {
			r.Fixable[f.Severity]++
		}
	}
	return r
}

func vuln(id string, s imagescan.Severity, fixed string) imagescan.Finding {
	return imagescan.Finding{ID: id, Severity: s, Package: "openssl", Installed: "3.0", Fixed: fixed}
}

// gatedRig is web with a gate (the lines under run.vulnerabilities) and a step before the activation, serving v1.
func gatedRig(t *testing.T, gate string) (*rig, *fakeScanner, string) {
	t.Helper()
	r := newRig(t, webProject+"      vulnerabilities:\n"+gate+"    before_activate:\n      - {name: migrate, run: {command: [migrate]}}\n")
	scan := &fakeScanner{}
	r.e.o.Scanner = scan
	return r, scan, r.serve(webRef, webV1)
}

// refused checks that nothing was started or run, and that the version that served still does.
func refused(t *testing.T, r *rig, d store.Deployment, old, status string) {
	t.Helper()
	if d.Status != status {
		t.Fatalf("status %s: %s", d.Status, d.Error)
	}
	if ran := r.sr.ran(); len(ran) != 0 {
		t.Errorf("steps ran: %v", ran)
	}
	if n := r.dk.called("create "); n != 0 {
		t.Errorf("%d containers were made", n)
	}
	if c := r.dk.container(old); c == nil || !c.running || r.state(webRef).Version != webV1 {
		t.Errorf("the old version does not serve: %+v, %+v", c, r.state(webRef))
	}
	wantSteps(t, d, map[string]string{store.StepBeforeActivate: store.StepSkipped, store.StepActivate: store.StepSkipped})
}

func TestAFixableVulnerabilityStopsTheDeploymentBeforeAnythingRuns(t *testing.T) {
	r, scan, old := gatedRig(t, "        block: critical\n")
	scan.rep = found(vuln("CVE-2026-1", imagescan.Critical, "3.1"), vuln("CVE-2026-2", imagescan.High, "3.1"))
	d := r.deploy(webRef, Request{Tag: "v2"})
	refused(t, r, d, old, store.StatusFailed)
	wantSteps(t, d, map[string]string{store.StepBuild: store.StepDone, store.StepScan: store.StepFailed})
	if !strings.Contains(d.Error, "1 fixable critical vulnerability") || !strings.Contains(d.Error, "CVE-2026-1") || strings.Contains(d.Error, "CVE-2026-2") || strings.Contains(d.Error, "\n") {
		t.Errorf("error %q", d.Error)
	}
	msgs := r.events(d.ID)
	for _, want := range []string{"1 critical (1 with a fix), 1 high (1 with a fix)", "CVE-2026-1 (critical) in openssl 3.0: fixed in 3.1"} {
		if !hasEvent(msgs, want) {
			t.Errorf("no %q in %v", want, msgs)
		}
	}
}

func TestWhatTheGateLetsThrough(t *testing.T) {
	ignore := func(until string) string {
		return "        block: critical\n        ignore:\n          - {id: cve-2026-1, reason: not reachable" + until + "}\n"
	}
	critical := vuln("CVE-2026-1", imagescan.Critical, "3.1")
	for _, c := range []struct {
		name    string
		gate    string
		rep     imagescan.Report
		refused bool
		log     string
	}{
		{"no fix yet", "        block: high\n", found(vuln("CVE-9", imagescan.Critical, ""), vuln("CVE-8", imagescan.High, "")), false, ""},
		{"a fixable high under block critical", "        block: critical\n", found(vuln("CVE-9", imagescan.High, "1")), false, ""},
		{"a fixable high under block high", "        block: high\n", found(vuln("CVE-9", imagescan.High, "1")), true, ""},
		{"a fixable medium under block high", "        block: high\n", found(vuln("CVE-9", imagescan.Medium, "1")), false, ""},
		{"accepted", ignore(""), found(critical), false, "accepted in the file"},
		{"accepted until a later day", ignore(", until: 2999-01-01"), found(critical), false, ""},
		{"accepted until a day that passed", ignore(", until: 2020-01-01"), found(critical), true, "was accepted until 2020-01-01: it counts again"},
		{"another one is not accepted", ignore(""), found(critical, vuln("CVE-9", imagescan.Critical, "1")), true, ""},
		{"more than the report lists", "        block: high\n", func() imagescan.Report {
			rep := found(vuln("CVE-9", imagescan.Critical, ""))
			rep.Fixable[imagescan.High], rep.Truncated = 4, true
			return rep
		}(), true, "4 more"},
	} {
		t.Run(c.name, func(t *testing.T) {
			r, scan, old := gatedRig(t, c.gate)
			scan.rep = c.rep
			d := r.deploy(webRef, Request{Tag: "v2"})
			if c.refused {
				refused(t, r, d, old, store.StatusFailed)
			} else if d.Status != store.StatusSucceeded {
				t.Fatalf("%s: %s", d.Status, d.Error)
			} else {
				wantSteps(t, d, map[string]string{store.StepScan: store.StepDone, store.StepBeforeActivate: store.StepDone})
			}
			if c.log != "" && !hasEvent(r.events(d.ID), c.log) {
				t.Errorf("no %q in %v", c.log, r.events(d.ID))
			}
		})
	}
}

func TestTheScanComesBeforeAnyStepWithSideEffects(t *testing.T) {
	r, scan, _ := gatedRig(t, "        block: critical\n")
	var ranThen []string
	var createdThen int
	scan.on = func(context.Context) error {
		ranThen, createdThen = r.sr.ran(), r.dk.called("create ")
		return nil
	}
	d := r.deploy(webRef, Request{Tag: "v2"})
	if d.Status != store.StatusSucceeded || len(ranThen) != 0 || createdThen != 0 || len(r.sr.ran()) != 1 {
		t.Fatalf("%s: before the scan %v ran and %d containers were made", d.Status, ranThen, createdThen)
	}
	var names []string
	for _, s := range d.Steps {
		names = append(names, s.Name)
	}
	if i := slices.Index(names, store.StepScan); i != slices.Index(names, store.StepBuild)+1 || i != slices.Index(names, store.StepBeforeActivate)-1 {
		t.Errorf("steps %v", names)
	}
}

func TestAScanThatCannotBeMade(t *testing.T) {
	t.Run("fails the deployment by default", func(t *testing.T) {
		r, scan, old := gatedRig(t, "        block: critical\n")
		scan.err = errors.New("it needs 5g of free disk")
		d := r.deploy(webRef, Request{Tag: "v2"})
		refused(t, r, d, old, store.StatusFailed)
		for _, want := range []string{"could not be judged", "free disk", "on_error: allow"} {
			if !strings.Contains(d.Error, want) {
				t.Errorf("error %q lacks %q", d.Error, want)
			}
		}
	})
	t.Run("lets it through with on_error allow", func(t *testing.T) {
		r, scan, _ := gatedRig(t, "        block: critical\n        on_error: allow\n")
		scan.err = errors.New("no route to host")
		d := r.deploy(webRef, Request{Tag: "v2"})
		if d.Status != store.StatusSucceeded || !hasEvent(r.events(d.ID), "deployed unchecked") {
			t.Fatalf("%s: %s", d.Status, d.Error)
		}
		wantSteps(t, d, map[string]string{store.StepScan: store.StepSkipped})
	})
}

func TestACancellationDuringTheScanIsNotAnErrorToAllow(t *testing.T) {
	r, scan, old := gatedRig(t, "        block: critical\n        on_error: allow\n")
	entered := make(chan struct{})
	scan.on = func(ctx context.Context) error {
		close(entered)
		<-ctx.Done()
		return ctx.Err()
	}
	id, _, err := r.e.Deploy(context.Background(), webRef, Request{Tag: "v2"})
	if err != nil {
		t.Fatal(err)
	}
	<-entered
	if err := r.e.Cancel(context.Background(), id, "me"); err != nil {
		t.Fatal(err)
	}
	refused(t, r, r.await(id), old, store.StatusCancelled)
}

func TestGoingBackIsNeverRefused(t *testing.T) {
	r, scan, _ := gatedRig(t, "        block: critical\n")
	scan.err = errors.New("no network")
	r.succeeded(webRef, webV2)
	r.dk.images[webV2] = true
	id, _, err := r.e.Rollback(context.Background(), webRef, "me")
	if err != nil {
		t.Fatal(err)
	}
	d := r.await(id)
	if d.Status != store.StatusSucceeded || d.Version != webV2 || len(scan.calls()) != 0 {
		t.Fatalf("%s %s: %s, scanned %v", d.Status, d.Version, d.Error, scan.calls())
	}
	wantSteps(t, d, map[string]string{store.StepScan: store.StepSkipped})
}

func TestTheImageThatServesIsNotScannedAgainButAMovedTagIs(t *testing.T) {
	r, scan, _ := gatedRig(t, "        block: critical\n")
	scan.rep = found(vuln("CVE-9", imagescan.Critical, "1"))
	d := r.deploy(webRef, Request{Tag: "v1"})
	if d.Status != store.StatusSucceeded || len(scan.calls()) != 0 {
		t.Fatalf("%s: %s, scanned %v", d.Status, d.Error, scan.calls())
	}
	r.dk.mu.Lock()
	r.dk.imageIDs = map[string]string{webV1: "img-rebuilt"}
	r.dk.mu.Unlock()
	if d := r.deploy(webRef, Request{Tag: "v1"}); d.Status != store.StatusFailed || len(scan.calls()) != 1 {
		t.Fatalf("%s: %s, scanned %v", d.Status, d.Error, scan.calls())
	}
}

func TestAServiceWithoutBlockIsNotScanned(t *testing.T) {
	r := newRig(t, webProject+"      vulnerabilities:\n        ignore: [{id: CVE-1, reason: fine}]\n")
	scan := &fakeScanner{err: errors.New("must not be asked")}
	r.e.o.Scanner = scan
	d := r.deploy(webRef, Request{Tag: "v1"})
	if d.Status != store.StatusSucceeded || len(scan.calls()) != 0 {
		t.Fatalf("%s: %s", d.Status, d.Error)
	}
	wantSteps(t, d, map[string]string{store.StepScan: store.StepSkipped})
}
