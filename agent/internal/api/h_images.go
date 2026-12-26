package api

import (
	"context"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/imagescan"
	"github.com/0x2u/keelson/agent/internal/model"
)

// acceptances is what the services that run an image accept of its vulnerabilities (run.vulnerabilities.ignore).
type acceptances struct {
	users []model.Ref
	// gates has the settings of each of users, nil for one that has none: a container that is no service of a project
	// accepts nothing.
	gates []*model.Vulnerabilities
}

// accepts reads what the users of an image accept, from the configuration in force; any is false when none accepts
// anything.
func (s *Server) acceptances(ctx context.Context, users []imagescan.User) (a acceptances, any bool) {
	cfg := s.d.Config.Current()
	for _, u := range users {
		if slices.Contains(a.users, u.Ref) {
			continue
		}
		var gate *model.Vulnerabilities
		if env := s.environment(ctx, cfg, u.Ref); env != nil {
			if svc := env.Services[u.Ref.Service]; svc != nil {
				if ct, _ := svc.Spec.(*model.Container); ct != nil && ct.Run != nil {
					gate = ct.Run.Vulnerabilities
				}
			}
		}
		a.users, a.gates = append(a.users, u.Ref), append(a.gates, gate)
		any = any || (gate != nil && len(gate.Ignore) > 0)
	}
	return a, any
}

// environment is the environment of ref, declared or generated for a pull request; nil for a ref that names none.
func (s *Server) environment(ctx context.Context, cfg *model.Config, ref model.Ref) *model.Env {
	i := slices.IndexFunc(cfg.Projects, func(p *model.Project) bool { return p.Name == ref.Project })
	if i < 0 {
		return nil
	}
	p := cfg.Projects[i]
	if pr, preview := model.ParsePreviewEnv(ref.Env); preview {
		row, err := s.d.Store.GetEnvironment(ctx, ref.Project, ref.Env)
		if err != nil {
			return nil
		}
		env, err := p.Instantiate(row.Template, pr)
		if err != nil {
			return nil
		}
		return env
	}
	env, _ := p.Effective(ref.Env)
	return env
}

// of lists which services accept the vulnerability id at now; all is true when every user of the image does.
func (a acceptances) of(id string, now time.Time) (by []apitypes.VulnerabilityAcceptance, all bool) {
	all = len(a.users) > 0
	for i, ref := range a.users {
		entry := a.gates[i].Acceptance(id)
		if entry == nil || !entry.Holds(now) {
			all = false
			continue
		}
		by = append(by, apitypes.VulnerabilityAcceptance{Project: ref.Project, Service: ref.Service, Env: ref.Env, Reason: entry.Reason, Until: entry.Until})
	}
	return by, all
}

// acceptedFixable counts, for each image, the vulnerabilities an update fixes that every service running it accepts.
func (s *Server) acceptedFixable(ctx context.Context, images []imagescan.Report) map[string]map[imagescan.Severity]int {
	out := map[string]map[imagescan.Severity]int{}
	now := time.Now()
	for _, im := range images {
		accepted, any := s.acceptances(ctx, im.UsedBy)
		if !any {
			continue
		}
		rep, err := s.d.Images.Report(im.ID)
		if err != nil {
			continue // gone since it was listed
		}
		counts := map[imagescan.Severity]int{}
		for _, f := range rep.Findings {
			if f.Fixed == "" {
				continue
			}
			if _, all := accepted.of(f.ID, now); all {
				counts[f.Severity]++
			}
		}
		out[im.ID] = counts
	}
	return out
}

// systemImages is GET /v2/system/images.
func (s *Server) systemImages(w http.ResponseWriter, r *http.Request) {
	if s.d.Images == nil {
		unavailable(w, "the scan of images")
		return
	}
	st := s.d.Images.State()
	out := apitypes.ImageScans{Enabled: st.Enabled, EverySeconds: int64(st.Every.Seconds()), Scanner: "Trivy " + imagescan.ScannerVersion, DatabaseAt: timeOrNil(st.DatabaseAt),
		Problem: st.Problem, Items: make([]apitypes.ImageScan, len(st.Images))}
	c, cancel := reqCtx(r)
	defer cancel()
	accepted := s.acceptedFixable(c, st.Images)
	for i, im := range st.Images {
		out.Items[i] = imageScanView(im, accepted[im.ID])
	}
	writeJSON(w, r, http.StatusOK, out)
}

// systemImage is GET /v2/system/images/{id}.
func (s *Server) systemImage(w http.ResponseWriter, r *http.Request) {
	if s.d.Images == nil {
		unavailable(w, "the scan of images")
		return
	}
	rep, err := s.d.Images.Report(r.PathValue("id"))
	if err != nil {
		s.fail(w, r, err)
		return
	}
	c, cancel := reqCtx(r)
	defer cancel()
	accepted, _ := s.acceptances(c, rep.UsedBy)
	now, fixable := time.Now(), map[imagescan.Severity]int{}
	out := apitypes.ImageVulnerabilities{Items: make([]apitypes.Vulnerability, len(rep.Findings)), Truncated: rep.Truncated}
	for i, f := range rep.Findings {
		by, all := accepted.of(f.ID, now)
		if all && f.Fixed != "" {
			fixable[f.Severity]++
		}
		out.Items[i] = apitypes.Vulnerability{ID: f.ID, Severity: apitypes.VulnerabilitySeverity(f.Severity), Package: f.Package, Installed: f.Installed, Fixed: f.Fixed, Title: f.Title, Path: f.Path, URL: f.URL,
			Accepted: all, Acceptances: by}
	}
	out.Image = imageScanView(rep, fixable)
	writeJSON(w, r, http.StatusOK, out)
}

func imageScanView(r imagescan.Report, accepted map[imagescan.Severity]int) apitypes.ImageScan {
	return apitypes.ImageScan{ID: r.ID, Image: r.Image, UsedBy: imageUsers(r.UsedBy), ScannedAt: timeOrNil(r.ScannedAt), Error: r.Error, OS: r.OS,
		Found: severityCounts(r.Found), Fixable: severityCounts(r.Fixable), AcceptedFixable: severityCounts(accepted)}
}

func severityCounts(m map[imagescan.Severity]int) apitypes.SeverityCounts {
	return apitypes.SeverityCounts{Critical: m[imagescan.Critical], High: m[imagescan.High], Medium: m[imagescan.Medium], Low: m[imagescan.Low], Unknown: m[imagescan.Unknown]}
}

// shortImage cuts the digest the engine names an image by once its tag has moved to a newer one, and the one an automatic
// update deploys a tag by.
func shortImage(name string) string {
	repo, digest, ok := strings.Cut(name, "sha256:")
	if !ok {
		return name
	}
	digest = digest[:min(len(digest), 12)]
	repo, pinned := strings.CutSuffix(repo, "@")
	switch {
	case !pinned:
		return digest
	case strings.LastIndexByte(repo, ':') > strings.LastIndexByte(repo, '/'):
		return repo
	}
	return repo + "@" + digest
}

// imagesCheck is the line of the machine's health about its images, when they are scanned. Only a critical vulnerability that
// an update fixes, and that the services running the image have not all accepted, is something to do: most images have
// others, and a warning that never goes away is read by nobody.
func imagesCheck(st imagescan.State, accepted map[string]map[imagescan.Severity]int) (apitypes.HostCheck, bool) {
	if !st.Enabled {
		return apitypes.HostCheck{}, false
	}
	out := apitypes.HostCheck{ID: "images", Category: apitypes.HostCategoryContainers, Title: "Known vulnerabilities in images"}
	var bad []string
	var scanned, failed int
	for _, im := range st.Images {
		if n := im.Fixable[imagescan.Critical] - accepted[im.ID][imagescan.Critical]; n > 0 {
			bad = append(bad, fmt.Sprintf("%s (%d)", shortImage(im.Image), n))
		}
		if !im.ScannedAt.IsZero() {
			scanned++
		}
		if im.Error != "" {
			failed++
		}
	}
	const listed = 5
	switch {
	case len(bad) > 0:
		out.Status = apitypes.HostCheckWarn
		names := strings.Join(bad[:min(len(bad), listed)], ", ")
		if len(bad) > listed {
			names += fmt.Sprintf(" and %d more", len(bad)-listed)
		}
		out.Detail = "Critical vulnerabilities that an update fixes in " + names + "."
		out.Fix = "Rebuild the image on a current base, or deploy a newer version of it. The Images tab lists what to update, and accepts what does not apply."
	case st.Problem != "":
		out.Status, out.Detail = apitypes.HostCheckUnknown, "The images cannot be scanned: "+st.Problem+"."
	case failed > 0:
		out.Status, out.Detail = apitypes.HostCheckUnknown, fmt.Sprintf("%d of %d images could not be scanned. The Images tab says why.", failed, len(st.Images))
	case scanned < len(st.Images):
		out.Status, out.Detail = apitypes.HostCheckUnknown, fmt.Sprintf("%d of %d images scanned so far.", scanned, len(st.Images))
	default:
		out.Status, out.Detail = apitypes.HostCheckOK, "No critical vulnerability that an update fixes in the images that run here."
		for _, a := range accepted {
			if a[imagescan.Critical] > 0 {
				out.Detail = "No critical vulnerability that an update fixes in the images that run here, apart from those their services accept."
				break
			}
		}
	}
	return out, true
}

// imageMetrics is what the scans found: nothing on a server that does not scan.
func imageMetrics(e *exposition, st imagescan.State) {
	if !st.Enabled {
		return
	}
	for _, im := range st.Images {
		l := []string{"image", im.Image, "image_id", im.ID[:min(len(im.ID), 12)]}
		e.flag("keelson_image_scan_success", "1 when the last scan of an image in use worked, 0 when it failed or none was made yet.", !im.ScannedAt.IsZero() && im.Error == "", l...)
		if im.ScannedAt.IsZero() {
			continue
		}
		e.gauge("keelson_image_scan_timestamp_seconds", "When an image in use was last scanned (Unix seconds).", seconds(im.ScannedAt), l...)
		for _, sev := range imagescan.Severities {
			const name, help = "keelson_image_vulnerabilities", "Known vulnerabilities of an image in use, by severity and by whether a newer version of the package fixes them."
			at := append(l[:len(l):len(l)], "severity", string(sev))
			e.gauge(name, help, float64(im.Fixable[sev]), append(at[:len(at):len(at)], "fixable", "true")...)
			e.gauge(name, help, float64(im.Found[sev]-im.Fixable[sev]), append(at[:len(at):len(at)], "fixable", "false")...)
		}
	}
}

var _ Images = (*imagescan.Scanner)(nil)
