package api

import (
	"fmt"
	"net/http"
	"strings"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/imagescan"
)

// systemImages is GET /v2/system/images.
func (s *Server) systemImages(w http.ResponseWriter, r *http.Request) {
	if s.d.Images == nil {
		unavailable(w, "the scan of images")
		return
	}
	st := s.d.Images.State()
	out := apitypes.ImageScans{Enabled: st.Enabled, EverySeconds: int64(st.Every.Seconds()), Scanner: "Trivy " + imagescan.ScannerVersion, DatabaseAt: timeOrNil(st.DatabaseAt),
		Problem: st.Problem, Items: make([]apitypes.ImageScan, len(st.Images))}
	for i, im := range st.Images {
		out.Items[i] = imageScanView(im)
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
	out := apitypes.ImageVulnerabilities{Image: imageScanView(rep), Items: make([]apitypes.Vulnerability, len(rep.Findings)), Truncated: rep.Truncated}
	for i, f := range rep.Findings {
		out.Items[i] = apitypes.Vulnerability{ID: f.ID, Severity: apitypes.VulnerabilitySeverity(f.Severity), Package: f.Package, Installed: f.Installed, Fixed: f.Fixed, Title: f.Title, Path: f.Path, URL: f.URL}
	}
	writeJSON(w, r, http.StatusOK, out)
}

func imageScanView(r imagescan.Report) apitypes.ImageScan {
	out := apitypes.ImageScan{ID: r.ID, Image: r.Image, UsedBy: make([]apitypes.ImageUser, len(r.UsedBy)), ScannedAt: timeOrNil(r.ScannedAt), Error: r.Error, OS: r.OS,
		Found: severityCounts(r.Found), Fixable: severityCounts(r.Fixable)}
	for i, u := range r.UsedBy {
		out.UsedBy[i] = apitypes.ImageUser{Container: u.Container, Project: u.Ref.Project, Service: u.Ref.Service, Env: u.Ref.Env}
	}
	return out
}

func severityCounts(m map[imagescan.Severity]int) apitypes.SeverityCounts {
	return apitypes.SeverityCounts{Critical: m[imagescan.Critical], High: m[imagescan.High], Medium: m[imagescan.Medium], Low: m[imagescan.Low], Unknown: m[imagescan.Unknown]}
}

// shortImage cuts the digest the engine names an image by once its tag has moved to a newer one.
func shortImage(name string) string {
	if d, ok := strings.CutPrefix(name, "sha256:"); ok && len(d) > 12 {
		return d[:12]
	}
	return name
}

// imagesCheck is the line of the machine's health about its images, when they are scanned. Only a critical vulnerability that
// an update fixes is something to do: most images have others, and a warning that never goes away is read by nobody.
func imagesCheck(st imagescan.State) (apitypes.HostCheck, bool) {
	if !st.Enabled {
		return apitypes.HostCheck{}, false
	}
	out := apitypes.HostCheck{ID: "images", Category: apitypes.HostCategoryContainers, Title: "Known vulnerabilities in images"}
	var bad []string
	var scanned, failed int
	for _, im := range st.Images {
		if n := im.Fixable[imagescan.Critical]; n > 0 {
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
		out.Fix = "Rebuild the image on a current base, or deploy a newer version of it. The Images tab lists what to update."
	case st.Problem != "":
		out.Status, out.Detail = apitypes.HostCheckUnknown, "The images cannot be scanned: "+st.Problem+"."
	case failed > 0:
		out.Status, out.Detail = apitypes.HostCheckUnknown, fmt.Sprintf("%d of %d images could not be scanned. The Images tab says why.", failed, len(st.Images))
	case scanned < len(st.Images):
		out.Status, out.Detail = apitypes.HostCheckUnknown, fmt.Sprintf("%d of %d images scanned so far.", scanned, len(st.Images))
	default:
		out.Status, out.Detail = apitypes.HostCheckOK, "No critical vulnerability that an update fixes in the images that run here."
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
