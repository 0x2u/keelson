package deploy

import (
	"context"
	"errors"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/imagewatch"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

const (
	webRepo = "ghcr.io/x/web"
	apiRepo = "ghcr.io/x/api"
	web3    = webRepo + ":1.29.3"
)

var apiRef = model.Of("shop", "api", model.EnvProduction)

func dig(c string) string { return "sha256:" + strings.Repeat(c, 64) }

// updateYAML is a project whose web service has the given `on`; more goes into the web service.
func updateYAML(on, more string) string {
	return `schema: 2
project: shop
environments:
  production: {server: node-a}
services:
  web:
    kind: container
    image: ghcr.io/x/web:1.29.3
    on: ` + on + `
` + more + `    run:
      strategy: replace
      health: {none: true, stable_after: 0s, timeout: 5s, interval: 1ms}
  api:
    kind: container
    image: ghcr.io/x/api:1.0.0
    on: {image_update: {policy: patch}}
    run:
      strategy: replace
      health: {none: true, stable_after: 0s, timeout: 5s, interval: 1ms}
`
}

const patchPolicy = "{image_update: {policy: patch}}"

type fakeOffers struct {
	mu sync.Mutex
	m  map[string]imagewatch.Offer
}

func (f *fakeOffers) Offer(name string) (imagewatch.Offer, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	o, ok := f.m[name]
	return o, ok
}

// fakeClock reads the time a test set, plus the time that went by since: the waits of a deployment need it to move.
type fakeClock struct {
	mu        sync.Mutex
	at, since time.Time
}

func (c *fakeClock) now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.at.Add(time.Since(c.since))
}

func (c *fakeClock) set(t time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.at, c.since = t, time.Now()
}

func (c *fakeClock) pass(d time.Duration) { c.set(c.now().Add(d)) }

type updateRig struct {
	*rig
	offers *fakeOffers
	clock  *fakeClock
}

// newUpdateRig has web:1.29.3 deployed; thursday noon.
func newUpdateRig(t *testing.T, yaml string) *updateRig {
	t.Helper()
	u := &updateRig{rig: newRig(t, yaml), offers: &fakeOffers{m: map[string]imagewatch.Offer{}}, clock: &fakeClock{}}
	u.clock.set(time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC))
	u.dk.now = u.clock.now
	u.wire()
	wantStatus(t, u.deploy(webRef, Request{}), store.StatusSucceeded)
	u.clock.pass(time.Hour)
	return u
}

func (u *updateRig) wire() {
	u.e.now = u.clock.now
	u.e.SetImageOffers(u.offers)
}

// restart is the agent started again on the same data.
func (u *updateRig) restart() {
	u.e.BeginShutdown()
	old := u.e
	u.e = New(old.o, u.cfg)
	u.e.PollEvery, u.e.soakEvery = old.PollEvery, old.soakEvery
	u.wire()
	u.t.Cleanup(u.e.BeginShutdown)
}

// offer is what the registry has for a name: rebuilt is the digest its tag names now ("" for the one that was deployed).
func (u *updateRig) offer(name, rebuilt string, patch, minor imagewatch.Tag, major string) {
	if rebuilt == "" {
		rebuilt = fakeDigest(name)
	}
	u.offers.mu.Lock()
	defer u.offers.mu.Unlock()
	u.offers.m[name] = imagewatch.Offer{CheckedAt: u.clock.now(), Digest: rebuilt, Patch: patch, Minor: minor, Major: major}
}

func patchTo(tag, digest string) imagewatch.Tag { return imagewatch.Tag{Name: tag, Digest: digest} }

var noTag imagewatch.Tag

func (u *updateRig) plan(ref model.Ref) ImagePlan {
	u.t.Helper()
	plans, err := u.e.ImagePlans(context.Background())
	if err != nil {
		u.t.Fatal(err)
	}
	i := slices.IndexFunc(plans, func(p ImagePlan) bool { return p.Ref == ref })
	if i < 0 {
		u.t.Fatalf("no plan of %s: %+v", ref, plans)
	}
	return plans[i]
}

func (u *updateRig) wantPlan(ref model.Ref, status apitypes.ImagePolicyStatus, version string) ImagePlan {
	u.t.Helper()
	p := u.plan(ref)
	if p.Status != status || p.Version != version {
		u.t.Fatalf("plan of %s: %s %q (%s), want %s %q", ref.Service, p.Status, p.Version, p.DeploymentID, status, version)
	}
	return p
}

func (u *updateRig) updates() []store.Deployment {
	u.t.Helper()
	page, err := u.st.ListDeployments(context.Background(), store.DeploymentFilter{Trigger: TriggerImageUpdate}, "", 50)
	if err != nil {
		u.t.Fatal(err)
	}
	return page.Items
}

// look is one look of the agent at its policies; it returns the deployment it started, "" for none.
func (u *updateRig) look() string {
	u.t.Helper()
	u.clock.pass(time.Second)
	before := u.updates()
	u.e.updateImages(context.Background())
	for _, d := range u.updates() {
		if !slices.ContainsFunc(before, func(b store.Deployment) bool { return b.ID == d.ID }) {
			return d.ID
		}
	}
	return ""
}

// update is a look that must start a deployment, awaited.
func (u *updateRig) update() store.Deployment {
	u.t.Helper()
	id := u.look()
	if id == "" {
		u.t.Fatalf("nothing was updated: %+v", u.plan(webRef))
	}
	d := u.await(id)
	u.clock.pass(time.Minute)
	return d
}

func (u *updateRig) rollback() store.Deployment {
	u.t.Helper()
	u.clock.pass(time.Minute)
	id, _, err := u.e.Rollback(context.Background(), webRef, "ada")
	if err != nil {
		u.t.Fatal(err)
	}
	d := u.await(id)
	u.clock.pass(time.Minute)
	return d
}

func TestEachImagePolicyTakesWhatItReaches(t *testing.T) {
	everything := [4]string{dig("9"), "1.29.4", "1.31.0", "2.0.0"}
	for name, c := range map[string]struct {
		policy  string
		offer   [4]string // rebuilt digest, patch, minor, major
		status  apitypes.ImagePolicyStatus
		version string
	}{
		"digest takes the rebuild only":    {"digest", everything, apitypes.PolicyDue, web3 + "@" + dig("9")},
		"patch":                            {"patch", everything, apitypes.PolicyDue, webRepo + ":1.29.4@" + dig("4")},
		"minor":                            {"minor", everything, apitypes.PolicyDue, webRepo + ":1.31.0@" + dig("5")},
		"patch includes the rebuild":       {"patch", [4]string{dig("9"), "", "1.31.0", ""}, apitypes.PolicyDue, web3 + "@" + dig("9")},
		"nothing within reach":             {"patch", [4]string{"", "", "1.31.0", ""}, apitypes.PolicyBeyond, "1.31.0"},
		"never a later major":              {"minor", [4]string{"", "", "", "2.0.0"}, apitypes.PolicyBeyond, "2.0.0"},
		"up to date":                       {"minor", [4]string{}, apitypes.PolicyCurrent, ""},
		"a later tag is beyond a rebuilds": {"digest", [4]string{"", "1.29.4", "", ""}, apitypes.PolicyCurrent, ""},
	} {
		t.Run(name, func(t *testing.T) {
			u := newUpdateRig(t, updateYAML("{image_update: {policy: "+c.policy+"}}", ""))
			tag := func(name, digest string) imagewatch.Tag {
				if name == "" {
					return noTag
				}
				return patchTo(name, digest)
			}
			u.offer(web3, c.offer[0], tag(c.offer[1], dig("4")), tag(c.offer[2], dig("5")), c.offer[3])
			u.wantPlan(webRef, c.status, c.version)
			if c.status != apitypes.PolicyDue {
				if id := u.look(); id != "" {
					t.Fatalf("deployed %s", u.await(id).Version)
				}
				return
			}
			d := u.update()
			wantStatus(t, d, store.StatusSucceeded)
			if d.Version != c.version || d.Actor != "agent" || u.state(webRef).Version != c.version {
				t.Errorf("deployed %s by %s, serving %s", d.Version, d.Actor, u.state(webRef).Version)
			}
		})
	}
}

// A rebuild of the same tag is a version of its own, and a rollback goes back to the image that served before it.
func TestARebuiltTagIsRolledBackToTheImageThatServed(t *testing.T) {
	u := newUpdateRig(t, updateYAML(patchPolicy, ""))
	u.dk.publish(web3, dig("9"))
	u.offer(web3, dig("9"), noTag, noTag, "")
	d := u.update()
	wantStatus(t, d, store.StatusSucceeded)
	entries, err := u.st.Audit(context.Background(), 10, 0)
	if err != nil || len(entries) != 1 || entries[0].Actor != "agent" || entries[0].Action != TriggerImageUpdate {
		t.Errorf("audit: %v %+v", err, entries)
	}
	u.wantPlan(webRef, apitypes.PolicyCurrent, "")

	back := u.rollback()
	wantStatus(t, back, store.StatusSucceeded)
	if want := web3 + "@" + fakeDigest(web3); back.Version != want || u.state(webRef).Version != want {
		t.Fatalf("rolled back to %s, want %s", back.Version, want)
	}
	if got := u.e.FollowedImages(context.Background()); !slices.Contains(got, web3) {
		t.Errorf("the tag is still followed: %v", got)
	}

	// The rebuild that was gone back from is not taken again, also after a restart; a later one is.
	u.restart()
	p := u.wantPlan(webRef, apitypes.PolicyHeld, web3+"@"+dig("9"))
	if p.DeploymentID != back.ID {
		t.Errorf("held by %s, want the rollback %s", p.DeploymentID, back.ID)
	}
	if id := u.look(); id != "" {
		t.Fatal("jumped forward after a rollback")
	}
	u.dk.publish(web3, dig("8"))
	u.offer(web3, dig("8"), noTag, noTag, "")
	if d := u.update(); d.Version != web3+"@"+dig("8") || d.Status != store.StatusSucceeded {
		t.Errorf("the later rebuild: %+v", d)
	}
}

func TestAGoBackHoldsWhatWasOnOfferAndTakesWhatComesAfter(t *testing.T) {
	for name, goBack := range map[string]func(u *updateRig){
		"rollback": func(u *updateRig) { wantStatus(u.t, u.rollback(), store.StatusSucceeded) },
		"deploying an earlier tag": func(u *updateRig) {
			u.clock.pass(time.Minute)
			wantStatus(u.t, u.deploy(webRef, Request{Tag: "1.29.3"}), store.StatusSucceeded)
		},
	} {
		t.Run(name, func(t *testing.T) {
			u := newUpdateRig(t, updateYAML(patchPolicy, ""))
			u.offer(web3, "", patchTo("1.29.4", dig("4")), noTag, "")
			wantStatus(t, u.update(), store.StatusSucceeded)
			goBack(u)

			// 1.29.3 serves again: neither 1.29.4 nor the rebuild of 1.29.3 that was already out then.
			u.offer(web3, "", patchTo("1.29.4", dig("4")), noTag, "")
			u.wantPlan(webRef, apitypes.PolicyHeld, webRepo+":1.29.4@"+dig("4"))
			if id := u.look(); id != "" {
				t.Fatal("jumped forward")
			}
			u.clock.pass(24 * time.Hour)
			u.offer(web3, "", patchTo("1.29.5", dig("5")), noTag, "")
			if d := u.update(); d.Version != webRepo+":1.29.5@"+dig("5") {
				t.Errorf("the later version: %s", d.Version)
			}
		})
	}
}

func TestAnUpdateThatFailedIsNotTriedAgainButALaterOneIs(t *testing.T) {
	u := newUpdateRig(t, updateYAML(patchPolicy, ""))
	u.dk.onStart = func(c *fakeContainer) {
		if strings.Contains(c.image, ":1.29.4@") {
			c.running, c.exitCode = false, 1
		}
	}
	u.offer(web3, "", patchTo("1.29.4", dig("4")), noTag, "")
	bad := u.update()
	if bad.Status == store.StatusSucceeded || u.state(webRef).Version != web3 {
		t.Fatalf("the broken version: %s, serving %s", bad.Status, u.state(webRef).Version)
	}
	for _, restarted := range []bool{false, true} {
		if restarted {
			u.restart()
		}
		p := u.wantPlan(webRef, apitypes.PolicyFailed, webRepo+":1.29.4@"+dig("4"))
		if p.DeploymentID != bad.ID || u.look() != "" {
			t.Fatalf("tried again (restarted: %v): %+v", restarted, p)
		}
	}
	u.offer(web3, "", patchTo("1.29.5", dig("5")), noTag, "")
	wantStatus(t, u.update(), store.StatusSucceeded)
}

// A registry that is down when the update is deployed says nothing about the image: a fix must not be lost to it.
func TestAnUpdateWhoseImageNeverRanIsTriedAgainADayLater(t *testing.T) {
	u := newUpdateRig(t, updateYAML(patchPolicy, ""))
	version := webRepo + ":1.29.4@" + dig("4")
	u.dk.pullErr[version] = errors.New("registry down")
	u.dk.pullErr[webRepo+"@"+dig("4")] = errors.New("registry down")
	u.offer(web3, "", patchTo("1.29.4", dig("4")), noTag, "")
	bad := u.update()
	wantStatus(t, bad, store.StatusFailed)
	u.clock.pass(23 * time.Hour)
	u.restart()
	p := u.wantPlan(webRef, apitypes.PolicyRetry, version)
	if p.DeploymentID != bad.ID || !p.At.Equal(bad.FinishedAt.Add(24*time.Hour)) || u.look() != "" {
		t.Fatalf("within the day: %+v", p)
	}
	u.clock.pass(2 * time.Hour)
	clear(u.dk.pullErr)
	wantStatus(t, u.update(), store.StatusSucceeded)
}

// An image the gate checked and refused is another matter: it stays what it is.
func TestAnUpdateTheGateRefusedIsNotTriedAgain(t *testing.T) {
	refused := store.Deployment{ID: "d", Status: store.StatusFailed, FinishedAt: new(time.Time), Error: refusedByGate + ": 1 fixable critical vulnerability",
		Steps: []store.Step{{Name: store.StepBuild, Status: store.StepDone}, {Name: store.StepScan, Status: store.StepFailed}}}
	if neverRan(refused) {
		t.Error("a refused image counts as one that never ran")
	}
	refused.Error = "the vulnerability gate could not be judged: no database"
	if !neverRan(refused) {
		t.Error("a scan that could not be made counts against the image")
	}
}

// An update the agent was deploying when it stopped ends by the recovery, and counts as any other.
func TestAnUpdateCutShortByARestartIsNotTriedAgain(t *testing.T) {
	u := newUpdateRig(t, updateYAML(patchPolicy, ""))
	u.offer(web3, "", patchTo("1.29.4", dig("4")), noTag, "")
	version := webRepo + ":1.29.4@" + dig("4")
	ctx := context.Background()
	d := store.Deployment{ID: store.NewID(), Ref: webRef, Kind: "container", Version: version, Trigger: TriggerImageUpdate, Actor: "agent", CreatedAt: u.clock.now()}
	if err := errors.Join(u.st.CreateDeployment(ctx, d), u.st.StartDeployment(ctx, d.ID, u.clock.now())); err != nil {
		t.Fatal(err)
	}
	u.wantPlan(webRef, apitypes.PolicyUpdating, version)
	u.restart()
	u.recover()
	if got := u.get(d.ID); got.Status != store.StatusFailed {
		t.Fatalf("after the recovery: %s", got.Status)
	}
	u.wantPlan(webRef, apitypes.PolicyFailed, version)
}

func TestMinAgeAndTheWindow(t *testing.T) {
	// Thursday 13:00 UTC at the first sight; two days later the window of Saturday night, Paris time, is open from 22:00 UTC.
	u := newUpdateRig(t, updateYAML(`{image_update: {policy: patch, min_age: 48h, window: {days: [sat], from: "23:00", to: "01:00", timezone: Europe/Paris}}}`, ""))
	offered := patchTo("1.29.4", dig("4"))
	version := webRepo + ":1.29.4@" + dig("4")
	u.offer(web3, "", offered, noTag, "")
	opens := time.Date(2026, 12, 26, 22, 0, 0, 0, time.UTC)
	p := u.wantPlan(webRef, apitypes.PolicyYoung, version)
	if !p.At.Equal(opens) {
		t.Errorf("at %s, want %s", p.At, opens)
	}

	// The age is counted from the first sight, across restarts of the agent.
	u.clock.pass(47 * time.Hour)
	u.restart()
	u.offer(web3, "", offered, noTag, "")
	u.wantPlan(webRef, apitypes.PolicyYoung, version)
	u.clock.pass(2 * time.Hour)
	if p := u.wantPlan(webRef, apitypes.PolicyScheduled, version); !p.At.Equal(opens) || u.look() != "" {
		t.Fatalf("outside the window: %+v", p)
	}
	// Past midnight in Paris it is still Saturday's window.
	u.clock.set(time.Date(2026, 12, 26, 23, 30, 0, 0, time.UTC))
	u.wantPlan(webRef, apitypes.PolicyDue, version)
	wantStatus(t, u.update(), store.StatusSucceeded)
}

func TestAServiceThatIsNotFreeIsLeftAlone(t *testing.T) {
	ctx := context.Background()
	offered := patchTo("1.29.4", dig("4"))
	version := webRepo + ":1.29.4@" + dig("4")

	t.Run("stopped", func(t *testing.T) {
		u := newUpdateRig(t, updateYAML(patchPolicy, ""))
		u.offer(web3, "", offered, noTag, "")
		if err := u.e.StopService(ctx, webRef); err != nil {
			t.Fatal(err)
		}
		u.wantPlan(webRef, apitypes.PolicyStopped, "")
		if u.look() != "" {
			t.Fatal("a stopped service was updated")
		}
	})

	t.Run("being deployed", func(t *testing.T) {
		u := newUpdateRig(t, updateYAML(patchPolicy, ""))
		u.offer(web3, "", offered, noTag, "")
		u.running(webRef, webRepo+":1.29.2", web3)
		u.wantPlan(webRef, apitypes.PolicyBusy, "")
		if u.look() != "" {
			t.Fatal("updated while another deployment runs")
		}
	})

	t.Run("manual gate", func(t *testing.T) {
		u := newUpdateRig(t, updateYAML(patchPolicy, ""))
		u.cfg.Projects[0].Environments["production"].Gate = "manual"
		u.offer(web3, "", offered, noTag, "")
		id := u.look()
		if d := u.get(id); d.Status != store.StatusPending || d.WaitingFor != store.WaitApproval {
			t.Fatalf("not gated: %+v", d)
		}
		if p := u.wantPlan(webRef, apitypes.PolicyApproval, version); p.DeploymentID != id || u.look() != "" {
			t.Fatalf("asked again while it waits: %+v", p)
		}
		if err := u.e.Reject(ctx, id, "ada"); err != nil {
			t.Fatal(err)
		}
		u.wantPlan(webRef, apitypes.PolicyFailed, version)
	})

	t.Run("deployed by digest", func(t *testing.T) {
		u := newUpdateRig(t, updateYAML(patchPolicy, ""))
		u.offer(web3, "", offered, noTag, "")
		wantStatus(t, u.deploy(webRef, Request{Digest: dig("7")}), store.StatusSucceeded)
		u.wantPlan(webRef, apitypes.PolicyPinned, "")
		if u.look() != "" {
			t.Fatal("a digest somebody chose was replaced")
		}
	})
}

func TestUpdatesRunOneAfterTheOther(t *testing.T) {
	u := newUpdateRig(t, updateYAML(patchPolicy, holdStep))
	// web was deployed by newUpdateRig before the step holds anything.
	wantStatus(t, u.deploy(apiRef, Request{}), store.StatusSucceeded)
	release := holding(u.rig)
	u.offer(web3, "", patchTo("1.29.4", dig("4")), noTag, "")
	u.offer(apiRepo+":1.0.0", "", patchTo("1.0.1", dig("a")), noTag, "")
	// Instances are read in the order of their names: api first.
	first := u.look()
	wantStatus(t, u.await(first), store.StatusSucceeded)
	second := u.look()
	waitEntered(t, u.rig)

	u.offer(apiRepo+":1.0.1", "", patchTo("1.0.2", dig("b")), noTag, "")
	u.wantPlan(apiRef, apitypes.PolicyQueued, apiRepo+":1.0.2@"+dig("b"))
	if u.look() != "" {
		t.Fatal("two updates at once")
	}
	release()
	wantStatus(t, u.await(second), store.StatusSucceeded)
	wantStatus(t, u.update(), store.StatusSucceeded)
	if v := u.state(apiRef).Version; v != apiRepo+":1.0.2@"+dig("b") {
		t.Errorf("api serves %s", v)
	}
}

// A deployment that names no version keeps what the policy took the service to, until the file names another tag.
func TestADeploymentOfTheFileDoesNotUndoAnUpdate(t *testing.T) {
	u := newUpdateRig(t, updateYAML(patchPolicy, ""))
	u.offer(web3, "", patchTo("1.29.4", dig("4")), noTag, "")
	wantStatus(t, u.update(), store.StatusSucceeded)
	updated := webRepo + ":1.29.4@" + dig("4")
	for range 2 {
		if d := u.deploy(webRef, Request{}); d.Version != updated {
			t.Fatalf("redeployed %s, want %s", d.Version, updated)
		}
		u.clock.pass(time.Minute)
	}
	// Going back to a version the policy took is kept the same way, though the file says 1.29.3.
	u.offer(webRepo+":1.29.4", dig("4"), patchTo("1.29.5", dig("5")), noTag, "")
	wantStatus(t, u.update(), store.StatusSucceeded)
	if back := u.rollback(); back.Version != updated {
		t.Fatalf("rolled back to %s", back.Version)
	}
	if d := u.deploy(webRef, Request{}); d.Version != updated {
		t.Errorf("after the rollback, redeployed %s", d.Version)
	}

	u.cfg.Projects[0].Services["web"].Spec.(*model.Container).Image = webRepo + ":1.30.0"
	if d := u.deploy(webRef, Request{}); d.Version != webRepo+":1.30.0" {
		t.Errorf("the file names another tag: deployed %s", d.Version)
	}
}
