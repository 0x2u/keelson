package api

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/imagescan"
)

func TestImagesInUseAreListedWithWhatWasFound(t *testing.T) {
	r := newRig(t)
	var list apitypes.ImageScans
	r.get("/v2/system/images").decode(t, &list)
	if !list.Enabled || list.EverySeconds != 86400 || len(list.Items) != 1 {
		t.Fatalf("%+v", list)
	}
	im := list.Items[0]
	if im.ScannedAt == nil || im.Found.Critical != 3 || im.Fixable.Critical != 1 || len(im.UsedBy) != 2 || im.UsedBy[0].Service != "web" || im.UsedBy[1].Project != "" {
		t.Errorf("%+v", im)
	}
	var one apitypes.ImageVulnerabilities
	r.get("/v2/system/images/"+im.ID).decode(t, &one)
	if !one.Truncated || len(one.Items) != 1 || one.Items[0].Severity != apitypes.VulnerabilityCritical || one.Items[0].Fixed != "3.1" {
		t.Errorf("%+v", one)
	}
	if a := r.get("/v2/system/images/" + strings.Repeat("b", 64)); a.status != 404 {
		t.Errorf("an image that is not in use: %d", a.status)
	}
}

func TestTheHealthOfTheMachineSaysWhatItsImagesNeed(t *testing.T) {
	images := &fakeImages{}
	r := newRig(t, func(r *rig) { r.deps.Images = images })
	check := func() *apitypes.HostCheck {
		var h apitypes.HostHealth
		r.get("/v2/system/health").decode(t, &h)
		var found *apitypes.HostCheck
		for i, c := range h.Checks {
			if c.ID == "images" {
				if found != nil {
					t.Fatal("the check is there twice")
				}
				found = &h.Checks[i]
			}
		}
		return found
	}
	for _, c := range []struct {
		name   string
		state  func(*imagescan.State)
		want   apitypes.HostCheckStatus
		detail string
	}{
		{"a critical one with a fix", nil, apitypes.HostCheckWarn, "web:v2 (1)"},
		{"an image without a tag", func(s *imagescan.State) { s.Images[0].Image = "sha256:" + strings.Repeat("b", 64) }, apitypes.HostCheckWarn, "bbbbbbbbbbbb (1)."},
		{"a tag deployed by digest", func(s *imagescan.State) { s.Images[0].Image = "reg:5000/web:v2@sha256:" + strings.Repeat("b", 64) }, apitypes.HostCheckWarn, "reg:5000/web:v2 (1)."},
		{"a digest without a tag", func(s *imagescan.State) { s.Images[0].Image = "reg:5000/web@sha256:" + strings.Repeat("b", 64) }, apitypes.HostCheckWarn, "reg:5000/web@bbbbbbbbbbbb (1)."},
		{"critical ones without a fix", func(s *imagescan.State) { s.Images[0].Fixable = nil }, apitypes.HostCheckOK, "No critical"},
		{"no scanner", func(s *imagescan.State) { s.Images[0].Fixable, s.Problem = nil, "no room" }, apitypes.HostCheckUnknown, "no room"},
		{"a scan that failed", func(s *imagescan.State) { s.Images[0].Fixable, s.Images[0].Error = nil, "bad" }, apitypes.HostCheckUnknown, "1 of 1"},
	} {
		images.state = c.state
		if got := check(); got == nil || got.Status != c.want || !strings.Contains(got.Detail, c.detail) {
			t.Errorf("%s: %+v", c.name, got)
		}
	}
	images.state = func(s *imagescan.State) { s.Enabled = false }
	if got := check(); got != nil {
		t.Errorf("a server that does not scan says %+v", got)
	}
}

func TestMetricsCountTheVulnerabilitiesOfImages(t *testing.T) {
	images := &fakeImages{}
	r := newRig(t, func(r *rig) { r.deps.Images = images })
	body := string(r.get("/v2/metrics").body)
	for _, want := range []string{
		`keelson_image_vulnerabilities{image="web:v2",image_id="aaaaaaaaaaaa",severity="critical",fixable="true"} 1`,
		`keelson_image_vulnerabilities{image="web:v2",image_id="aaaaaaaaaaaa",severity="critical",fixable="false"} 2`,
		`keelson_image_scan_success{image="web:v2",image_id="aaaaaaaaaaaa"} 1`,
	} {
		if !strings.Contains(body, want) {
			t.Errorf("no %s", want)
		}
	}
	images.state = func(s *imagescan.State) { s.Enabled = false }
	if strings.Contains(string(r.get("/v2/metrics").body), "keelson_image_vulnerabilities") {
		t.Error("series on a server that does not scan")
	}
}

func TestAVulnerabilityEveryServiceOfAnImageAcceptsAsksNothing(t *testing.T) {
	images := &fakeImages{}
	onlyWeb := func(s *imagescan.State) { s.Images[0].UsedBy = s.Images[0].UsedBy[:1] }
	gated := strings.Replace(shopYAML, "    run: {port: 80}\n", "    run: {port: 80, vulnerabilities: {ignore: [{id: CVE-1, reason: not reachable}]}}\n", 1)
	r := newRig(t, func(r *rig) {
		r.deps.Images = images
		if err := os.WriteFile(filepath.Join(r.dir, "projects.d", "shop.yaml"), []byte(gated), 0o644); err != nil {
			t.Fatal(err)
		}
		if _, err := r.cfg.Reload(context.Background()); err != nil {
			t.Fatal(err)
		}
	})
	health := func() apitypes.HostCheck {
		var h apitypes.HostHealth
		r.get("/v2/system/health").decode(t, &h)
		i := slices.IndexFunc(h.Checks, func(c apitypes.HostCheck) bool { return c.ID == "images" })
		return h.Checks[i]
	}
	// A container that is no service of a project runs it too, and accepts nothing.
	if got := health(); got.Status != apitypes.HostCheckWarn {
		t.Errorf("%+v", got)
	}
	images.state = onlyWeb
	if got := health(); got.Status != apitypes.HostCheckOK || !strings.Contains(got.Detail, "accept") {
		t.Errorf("%+v", got)
	}
	var list apitypes.ImageScans
	r.get("/v2/system/images").decode(t, &list)
	if im := list.Items[0]; im.Fixable.Critical != 1 || im.AcceptedFixable.Critical != 1 {
		t.Errorf("%+v", im)
	}
}

func TestAnImageSaysWhichServicesAcceptItsVulnerabilities(t *testing.T) {
	gated := strings.Replace(shopYAML, "    run: {port: 80}\n", "    run: {port: 80, vulnerabilities: {ignore: [{id: CVE-1, reason: not reachable, until: 2999-01-01}]}}\n", 1)
	r := newRig(t, func(r *rig) {
		if err := os.WriteFile(filepath.Join(r.dir, "projects.d", "shop.yaml"), []byte(gated), 0o644); err != nil {
			t.Fatal(err)
		}
		if _, err := r.cfg.Reload(context.Background()); err != nil {
			t.Fatal(err)
		}
	})
	var one apitypes.ImageVulnerabilities
	r.get("/v2/system/images/"+webImage.ID).decode(t, &one)
	v := one.Items[0]
	want := apitypes.VulnerabilityAcceptance{Project: "shop", Service: "web", Env: "production", Reason: "not reachable", Until: "2999-01-01"}
	// One user of the image accepts it, the other is no service: it is not accepted for the image.
	if v.Accepted || len(v.Acceptances) != 1 || v.Acceptances[0] != want || one.Image.AcceptedFixable.Critical != 0 {
		t.Errorf("%+v, %+v", v, one.Image)
	}
}
