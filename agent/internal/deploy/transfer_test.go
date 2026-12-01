package deploy

import (
	"archive/tar"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

// transferDocker gives the fake engine the two operations that move an image: what it has saved, what it was asked to
// load, and the platform it runs.
type transferDocker struct {
	*fakeDocker
	mu       sync.Mutex
	saved    map[string][]byte
	loaded   [][]byte
	loadErr  error
	loadsAs  string
	platform *docker.EngineInfo
}

func (d *transferDocker) SaveImage(_ context.Context, ref string) (io.ReadCloser, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	data, ok := d.saved[ref]
	if !ok {
		return nil, &docker.Error{Status: 404, Message: "no such image"}
	}
	return io.NopCloser(bytes.NewReader(data)), nil
}

func (d *transferDocker) LoadImage(_ context.Context, r io.Reader) error {
	data, err := io.ReadAll(r)
	if err != nil {
		return err
	}
	d.mu.Lock()
	d.loaded = append(d.loaded, data)
	err, as := d.loadErr, d.loadsAs
	d.mu.Unlock()
	if err == nil && as != "" {
		d.fakeDocker.mu.Lock()
		d.fakeDocker.images[as] = true
		d.fakeDocker.mu.Unlock()
	}
	return err
}

func (d *transferDocker) Info(context.Context) (*docker.EngineInfo, error) {
	if d.platform != nil {
		return d.platform, nil
	}
	return &docker.EngineInfo{OSType: "linux", Arch: "amd64"}, nil
}

func (d *transferDocker) loadedCount() int {
	d.mu.Lock()
	defer d.mu.Unlock()
	return len(d.loaded)
}

// transferRig is a rig whose engine can save and load images.
func transferRig(t *testing.T) (*rig, *transferDocker) {
	t.Helper()
	r := newRig(t, webProject)
	td := &transferDocker{fakeDocker: r.dk, saved: map[string][]byte{}}
	r.e.eng = td
	return r, td
}

const archiveConfig = "blobs/sha256/cfg"

// archiveOf writes the tar docker save would: a manifest.json naming the images, the image config, and a stand-in for the
// layers.
func archiveOf(t *testing.T, config string, refs ...string) []byte {
	t.Helper()
	var buf bytes.Buffer
	tw := tar.NewWriter(&buf)
	put := func(name string, body []byte) {
		if err := tw.WriteHeader(&tar.Header{Name: name, Mode: 0o644, Size: int64(len(body))}); err != nil {
			t.Fatal(err)
		}
		if _, err := tw.Write(body); err != nil {
			t.Fatal(err)
		}
	}
	put("blobs/sha256/aaaa", []byte("layer"))
	if config != "" {
		put(archiveConfig, []byte(config))
	}
	var manifest []map[string]any
	for _, ref := range refs {
		manifest = append(manifest, map[string]any{"Config": archiveConfig, "RepoTags": []string{ref}})
	}
	raw, _ := json.Marshal(manifest)
	put("manifest.json", raw)
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

const amd64Config = `{"architecture":"amd64","os":"linux"}`

func sumOf(data []byte) string {
	h := sha256.Sum256(data)
	return hex.EncodeToString(h[:])
}

func TestExportStreamsAVersionThisServerBuilt(t *testing.T) {
	r, td := transferRig(t)
	ctx := context.Background()
	td.saved[webV1] = []byte("the image")
	if err := r.st.RecordVersion(ctx, webRef, webV1, store.OriginBuilt, time.Now()); err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	if err := r.e.ExportVersion(ctx, webRef, webV1, &out); err != nil || out.String() != "the image" {
		t.Fatalf("export: %q, %v", out.String(), err)
	}

	// A registry image the engine happens to hold is not exported: only what exists nowhere else is.
	td.saved[webV2] = []byte("a pulled image")
	if err := r.e.ExportVersion(ctx, webRef, webV2, io.Discard); !errors.Is(err, ErrNoVersion) {
		t.Errorf("a version nobody built here: %v", err)
	}
	// A version this server built whose image was pruned since.
	if err := r.st.RecordVersion(ctx, webRef, webV3, store.OriginBuilt, time.Now()); err != nil {
		t.Fatal(err)
	}
	if err := r.e.ExportVersion(ctx, webRef, webV3, io.Discard); !errors.Is(err, ErrNoVersion) {
		t.Errorf("a pruned version: %v", err)
	}
	if err := r.e.ExportVersion(ctx, model.Of("shop", "nope", "production"), webV1, io.Discard); !isUnknown(err) {
		t.Errorf("an unknown service: %v", err)
	}
}

func TestImportLoadsTheVersionAndRecordsThatItIsOnlyHere(t *testing.T) {
	r, td := transferRig(t)
	td.loadsAs = webV1
	data := archiveOf(t, amd64Config, webV1)

	if err := r.e.ImportVersion(context.Background(), webRef, webV1, bytes.NewReader(data), strings.ToUpper(sumOf(data))); err != nil {
		t.Fatal(err)
	}
	if td.loadedCount() != 1 || !bytes.Equal(td.loaded[0], data) {
		t.Error("the engine did not receive the archive")
	}
	if local, err := r.st.BuiltHere(context.Background(), webRef, webV1); err != nil || !local {
		t.Errorf("the version is not recorded as local: %v %v", local, err)
	}
	if left, _ := filepath.Glob(filepath.Join(r.e.o.DataDir, "tmp", "*")); len(left) != 0 {
		t.Errorf("the spool was left behind: %v", left)
	}
	// It can be exported again, to a third server.
	td.saved[webV1] = data
	var out bytes.Buffer
	if err := r.e.ExportVersion(context.Background(), webRef, webV1, &out); err != nil || !bytes.Equal(out.Bytes(), data) {
		t.Errorf("re-export: %v", err)
	}
}

func TestImportRefusesAnArchiveNobodyVouchedFor(t *testing.T) {
	r, td := transferRig(t)
	data := archiveOf(t, amd64Config, webV1)
	ctx := context.Background()
	if err := r.e.ImportVersion(ctx, webRef, webV1, bytes.NewReader(data), sumOf([]byte("other"))); !errors.Is(err, ErrChecksum) {
		t.Errorf("wrong checksum: %v", err)
	}
	if err := r.e.ImportVersion(ctx, webRef, webV1, bytes.NewReader(data), ""); !errors.Is(err, ErrChecksum) {
		t.Errorf("no checksum: %v", err)
	}
	if td.loadedCount() != 0 {
		t.Error("something was loaded from bytes nobody vouched for")
	}
	if left, _ := filepath.Glob(filepath.Join(r.e.o.DataDir, "tmp", "*")); len(left) != 0 {
		t.Errorf("the spool was left behind: %v", left)
	}
}

func TestImportChecksWhatTheArchiveHolds(t *testing.T) {
	r, td := transferRig(t)
	ctx := context.Background()
	try := func(data []byte, version string) error {
		return r.e.ImportVersion(ctx, webRef, version, bytes.NewReader(data), sumOf(data))
	}

	if err := try(archiveOf(t, amd64Config, webV2), webV1); !errors.Is(err, ErrBadArchive) {
		t.Errorf("another tag: %v", err)
	}
	if err := try(archiveOf(t, amd64Config, webV1, webV2), webV1); !errors.Is(err, ErrBadArchive) {
		t.Errorf("two images: %v", err)
	}
	if err := try([]byte("not a tar at all"), webV1); !errors.Is(err, ErrBadArchive) {
		t.Errorf("not an archive: %v", err)
	}
	if err := try(archiveOf(t, "", webV1), webV1); !errors.Is(err, ErrBadArchive) {
		t.Errorf("no image config: %v", err)
	}
	if err := try(archiveOf(t, `{"os":"linux"}`, webV1), webV1); !errors.Is(err, ErrBadArchive) {
		t.Errorf("a config that does not say its platform: %v", err)
	}
	var platform *PlatformError
	if err := try(archiveOf(t, `{"architecture":"arm64","os":"linux"}`, webV1), webV1); !errors.As(err, &platform) || platform.Image != "linux/arm64" || platform.Engine != "linux/amd64" {
		t.Errorf("another platform: %v", err)
	}
	if err := try(archiveOf(t, amd64Config, "ghcr.io/x/api:v1"), "ghcr.io/x/api:v1"); !errors.Is(err, ErrInvalidTarget) {
		t.Errorf("another service's repository: %v", err)
	}
	if err := try(archiveOf(t, amd64Config, "ghcr.io/x/web@sha256:"+strings.Repeat("a", 64)), "ghcr.io/x/web@sha256:"+strings.Repeat("a", 64)); !errors.Is(err, ErrInvalidTarget) {
		t.Errorf("a digest: %v", err)
	}
	if td.loadedCount() != 0 {
		t.Error("an archive that failed its checks was loaded")
	}
	if local, _ := r.st.BuiltHere(ctx, webRef, webV1); local {
		t.Error("a refused import was recorded")
	}
}

func TestImportFailsWhenTheEngineDoesNotCreateTheImage(t *testing.T) {
	r, td := transferRig(t)
	data := archiveOf(t, amd64Config, webV1)
	if err := r.e.ImportVersion(context.Background(), webRef, webV1, bytes.NewReader(data), sumOf(data)); !errors.Is(err, ErrBadArchive) {
		t.Errorf("an engine that loads nothing: %v", err)
	}
	td.loadErr = errors.New("disk full")
	td.loadsAs = webV1
	if err := r.e.ImportVersion(context.Background(), webRef, webV1, bytes.NewReader(data), sumOf(data)); err == nil || !strings.Contains(err.Error(), "disk full") {
		t.Errorf("a failing load: %v", err)
	}
	if local, _ := r.st.BuiltHere(context.Background(), webRef, webV1); local {
		t.Error("a failed import was recorded")
	}
}

func TestImportRefusesWhatExceedsTheLimit(t *testing.T) {
	r, td := transferRig(t)
	was := maxImportBytes
	maxImportBytes = 64
	t.Cleanup(func() { maxImportBytes = was })
	data := archiveOf(t, amd64Config, webV1)
	if err := r.e.ImportVersion(context.Background(), webRef, webV1, bytes.NewReader(data), sumOf(data)); !errors.Is(err, ErrArchiveTooLarge) {
		t.Errorf("an archive above the limit: %v", err)
	}
	if td.loadedCount() != 0 {
		t.Error("an archive above the limit was loaded")
	}
	if left, _ := os.ReadDir(filepath.Join(r.e.o.DataDir, "tmp")); len(left) != 0 {
		t.Errorf("the spool was left behind: %v", left)
	}
}

func TestImportWaitsForNoOne(t *testing.T) {
	r, td := transferRig(t)
	td.loadsAs = webV1
	data := archiveOf(t, amd64Config, webV1)
	release, ok := r.e.hold(webRef, "test")
	if !ok {
		t.Fatal("held already")
	}
	err := r.e.ImportVersion(context.Background(), webRef, webV1, bytes.NewReader(data), sumOf(data))
	release()
	if !errors.Is(err, ErrBusy) || td.loadedCount() != 0 {
		t.Errorf("a service that is deployed meanwhile: %v", err)
	}
}

func TestAnImportOfAnUnknownServiceIsRefused(t *testing.T) {
	r, _ := transferRig(t)
	data := archiveOf(t, amd64Config, webV1)
	if err := r.e.ImportVersion(context.Background(), model.Of("shop", "nope", "production"), webV1, bytes.NewReader(data), sumOf(data)); !isUnknown(err) {
		t.Errorf("error %v", err)
	}
	r.e.BeginShutdown()
	if err := r.e.ImportVersion(context.Background(), webRef, webV1, bytes.NewReader(data), sumOf(data)); !errors.Is(err, ErrShuttingDown) {
		t.Errorf("error %v", err)
	}
}
