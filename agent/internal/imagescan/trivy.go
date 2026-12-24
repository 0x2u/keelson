package imagescan

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/steps"
)

// Trivy, by the digest of its multi-platform image: a tag can be made to point at something else, and in March 2026 it was.
const (
	scannerRepo    = "aquasec/trivy"
	scannerDigest  = "sha256:6c905f47039ccead7e05e9c452b9a880e02d5a410d7eb6b70fa71fd9f7f54a36"
	ScannerVersion = "0.77.0"

	containerName = "keelson-image-scan"
)

const (
	pullTimeout = 10 * time.Minute
	runTimeout  = 20 * time.Minute
	memory      = 1 << 30
	nanoCPUs    = 1e9
	// roomForDatabase is what an update of the database needs at its peak: the old one, the new one and its download.
	roomForDatabase = 5 << 30
	// roomLeft is what a scan never touches: the copy of the image, and what is unpacked of it, stop before.
	roomLeft  = 1 << 30
	maxReport = 128 << 20
)

// imageSource gives the images: the scanner's own, and those to scan.
type imageSource interface {
	ImageRepoDigests(ctx context.Context, id string) ([]string, error)
	Pull(ctx context.Context, repo, ref, auth string, progress func(string)) error
	SaveImage(ctx context.Context, ref string) (io.ReadCloser, error)
}

// prepare gets the scanner and a current database of vulnerabilities. A database that cannot be updated is still used.
func (s *Scanner) prepare(ctx context.Context) error {
	image := scannerRepo + "@" + scannerDigest
	if _, err := s.eng.ImageRepoDigests(ctx, image); docker.IsNotFound(err) {
		pctx, cancel := context.WithTimeout(ctx, pullTimeout)
		defer cancel()
		if err := s.eng.Pull(pctx, scannerRepo, scannerDigest, "", func(string) {}); err != nil {
			return fmt.Errorf("get the scanner %s: %w", image, err)
		}
	} else if err != nil {
		return err
	}
	if err := s.updateDatabase(ctx); err != nil {
		if databaseTime(s.cacheDir()).IsZero() {
			return fmt.Errorf("get the database of vulnerabilities: %w", err)
		}
		s.log.Warn("could not update the database of vulnerabilities: using the one at hand", "err", err)
	}
	return nil
}

// updateDatabase downloads the database when it is missing or a day old, which the scanner judges by itself.
func (s *Scanner) updateDatabase(ctx context.Context) error {
	tmp := filepath.Join(s.cacheDir(), "tmp")
	if err := freshDir(tmp); err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	free, err := s.free()
	if err != nil {
		return err
	}
	if free < roomForDatabase {
		return fmt.Errorf("it needs %s of free disk and %s are left", model.ByteSize(roomForDatabase), model.ByteSize(free))
	}
	return s.run(ctx, "bridge", "/cache/tmp", []string{s.cacheDir() + ":/cache"}, "image", "--cache-dir", "/cache", "--download-db-only", "--no-progress")
}

type scanned struct {
	os       string
	findings []Finding
}

// scanImage scans one image, in a directory of its own that is gone afterwards.
func (s *Scanner) scanImage(ctx context.Context, image string) (scanned, error) {
	work := filepath.Join(s.dir, "work")
	// Made anew for each scan: what the scanner of the last one left there is never followed.
	if err := freshDir(work); err != nil {
		return scanned{}, err
	}
	defer os.RemoveAll(work)
	if err := os.Mkdir(filepath.Join(work, "tmp"), 0o700); err != nil {
		return scanned{}, err
	}
	if err := s.copyImage(ctx, image, filepath.Join(work, "image.tar")); err != nil {
		return scanned{}, fmt.Errorf("copy the image: %w", err)
	}
	err := s.run(ctx, "none", "/work/tmp", []string{s.cacheDir() + ":/cache:ro", work + ":/work"},
		"image", "--input", "/work/image.tar", "--output", "/work/report.json", "--format", "json", "--scanners", "vuln",
		"--cache-dir", "/cache", "--cache-backend", "memory", "--skip-db-update", "--offline-scan", "--skip-version-check",
		// Java archives need a second database, of more than a gigabyte.
		"--skip-java-db-update", "--skip-files", "**/*.jar",
		"--timeout", (runTimeout - time.Minute).String(), "--no-progress")
	if err != nil {
		return scanned{}, err
	}
	return readReport(filepath.Join(work, "report.json"))
}

// copyImage writes the image to a file, as long as unpacking as much again would leave room on the disk.
func (s *Scanner) copyImage(ctx context.Context, image, to string) error {
	free, err := s.free()
	if err != nil {
		return err
	}
	if free <= roomLeft {
		return fmt.Errorf("only %s of disk are free", model.ByteSize(free))
	}
	limit := int64(free-roomLeft) / 2
	ctx, cancel := context.WithTimeout(ctx, pullTimeout)
	defer cancel()
	src, err := s.eng.SaveImage(ctx, image)
	if err != nil {
		return err
	}
	defer src.Close()
	f, err := os.OpenFile(to, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	defer f.Close()
	n, err := io.Copy(f, io.LimitReader(src, limit+1))
	if err != nil {
		return err
	}
	if n > limit {
		return fmt.Errorf("not enough disk: %s are free, and the image is over %s", model.ByteSize(free), model.ByteSize(limit))
	}
	return f.Close()
}

// run runs the scanner once, as the agent's own unprivileged user, and returns the reason it gave when it fails.
func (s *Scanner) run(ctx context.Context, network, tmp string, binds []string, args ...string) error {
	ctx, cancel := context.WithTimeout(ctx, runTimeout)
	defer cancel()
	// One that an agent that died left behind.
	if err := s.eng.RemoveThrowaway(ctx, containerName); err != nil && !docker.IsNotFound(err) {
		return err
	}
	var last string
	code, err := docker.RunThrowaway(ctx, s.eng, s.log, docker.ContainerSpec{
		Name: containerName, Image: scannerRepo + "@" + scannerDigest, Cmd: args, Env: []string{"HOME=" + tmp, "TMPDIR=" + tmp},
		Labels: map[string]string{model.LabelManaged: "true", model.LabelRole: model.RoleStep, steps.LabelStepTimeout: runTimeout.String()},
		Binds:  binds, NetworkMode: network, RestartPolicy: "no", User: fmt.Sprintf("%d:%d", os.Getuid(), os.Getgid()),
		CapDrop: []string{"ALL"}, ReadOnly: true, Memory: memory, NanoCPUs: nanoCPUs,
	}, func(line string) {
		if strings.TrimSpace(line) != "" {
			last = line
		}
	})
	switch {
	case err != nil:
		return err
	case code == 137:
		return errors.New("the scanner was stopped, most likely for lack of memory")
	case code != 0:
		return fmt.Errorf("the scanner failed (exit code %d): %s", code, reason(last))
	}
	return nil
}

// reason is what a line of the scanner's log says, without its time and level.
func reason(line string) string {
	if parts := strings.Split(line, "\t"); len(parts) > 2 {
		line = strings.Join(parts[2:], " ")
	}
	return cut(line, maxTitle)
}

func cut(s string, n int) string {
	if r := []rune(s); len(r) > n {
		return string(r[:n-1]) + "…"
	}
	return s
}

// freshDir is an empty directory at path, whatever was there.
func freshDir(path string) error {
	if err := os.RemoveAll(path); err != nil {
		return err
	}
	return os.MkdirAll(path, 0o700)
}

// databaseTime is when the database under cache was made; zero when there is none.
func databaseTime(cache string) time.Time {
	var meta struct{ UpdatedAt time.Time }
	b, err := os.ReadFile(filepath.Join(cache, "db", "metadata.json"))
	if err != nil || json.Unmarshal(b, &meta) != nil {
		return time.Time{}
	}
	return meta.UpdatedAt
}

// readReport reads the scanner's own report.
func readReport(path string) (scanned, error) {
	fi, err := os.Lstat(path)
	if err != nil {
		return scanned{}, err
	}
	if !fi.Mode().IsRegular() || fi.Size() > maxReport {
		return scanned{}, errors.New("the scanner's report cannot be read")
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return scanned{}, err
	}
	var doc struct {
		Metadata struct {
			OS struct{ Family, Name string }
		}
		Results []struct {
			Target, Class   string
			Vulnerabilities []struct {
				VulnerabilityID, PkgName, InstalledVersion, FixedVersion, Severity, Title, PrimaryURL string
			}
		}
	}
	if err := json.Unmarshal(b, &doc); err != nil {
		return scanned{}, fmt.Errorf("the scanner's report: %w", err)
	}
	out := scanned{os: strings.TrimSpace(doc.Metadata.OS.Family + " " + doc.Metadata.OS.Name)}
	seen := map[Finding]bool{}
	for _, res := range doc.Results {
		from := res.Target
		if res.Class == "os-pkgs" {
			from = "" // the name of the archive
		}
		for _, v := range res.Vulnerabilities {
			f := Finding{ID: v.VulnerabilityID, Severity: severity(v.Severity), Package: v.PkgName, Installed: v.InstalledVersion, Fixed: v.FixedVersion,
				Title: cut(v.Title, maxTitle), Path: from, URL: v.PrimaryURL}
			if !seen[f] {
				seen[f] = true
				out.findings = append(out.findings, f)
			}
		}
	}
	return out, nil
}

func severity(s string) Severity {
	switch v := Severity(strings.ToLower(s)); v {
	case Critical, High, Medium, Low:
		return v
	}
	return Unknown
}
