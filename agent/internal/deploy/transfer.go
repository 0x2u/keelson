package deploy

import (
	"archive/tar"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

// maxImportBytes bounds what an import accepts: an image tar of a few gigabytes is normal, an endless stream is not. It
// is a variable only so that a test can lower it.
var maxImportBytes int64 = 8 << 30

// Errors of the transfer of versions between servers.
var (
	// ErrBadArchive: the archive is not what was announced: unreadable, or it holds another image.
	ErrBadArchive = errors.New("invalid image archive")
	// ErrChecksum: the archive does not have the sha256 the sender gave.
	ErrChecksum = errors.New("the archive does not match its sha256")
	// ErrArchiveTooLarge: the archive is above the size an import accepts.
	ErrArchiveTooLarge = errors.New("the archive is larger than the import limit (8 GiB)")
	// ErrNotTransferable: versions of this kind of service do not move between servers.
	ErrNotTransferable = errors.New("versions of this kind of service cannot be transferred")
)

// PlatformError is returned when an image is for another platform than the engine runs: it would load fine and fail to
// start, far from the cause.
type PlatformError struct{ Image, Engine string }

func (e *PlatformError) Error() string {
	return fmt.Sprintf("the image is for %s but this engine runs %s", e.Image, e.Engine)
}

// transferer returns what moves the versions of the service, and the service.
func (e *Engine) transferer(ctx context.Context, ref model.Ref) (Transferer, Instance, error) {
	in, err := e.instance(ctx, ref)
	if err != nil {
		return nil, Instance{}, err
	}
	a, err := e.activator(in)
	if err != nil {
		return nil, Instance{}, err
	}
	t, ok := a.(Transferer)
	if !ok {
		return nil, Instance{}, fmt.Errorf("%w: %s", ErrNotTransferable, in.Service.Kind)
	}
	return t, in, nil
}

// ExportVersion streams a version of a service as an archive, for the server that will run it. Only a version this
// server built or received can be exported (never one the engine happens to hold): ErrNoVersion otherwise.
func (e *Engine) ExportVersion(ctx context.Context, ref model.Ref, version string, w io.Writer) error {
	t, in, err := e.transferer(ctx, ref)
	if err != nil {
		return err
	}
	rc, err := t.Export(ctx, in, version)
	if err != nil {
		return err
	}
	defer rc.Close()
	_, err = io.Copy(w, rc)
	return err
}

// ImportVersion receives an archive as a version of a service and records that the version exists nowhere but here, so
// that deploying it does not pull. The archive is read to a file first, to check its sha256 (the sender's, as it must
// be: nothing is loaded from bytes nobody vouched for) and its size; the service is held only while the version loads,
// so that a deployment's image pruning cannot remove it in between.
func (e *Engine) ImportVersion(ctx context.Context, ref model.Ref, version string, r io.Reader, sha256sum string) error {
	if e.stopping.Load() {
		return ErrShuttingDown
	}
	t, in, err := e.transferer(ctx, ref)
	if err != nil {
		return err
	}
	file, err := e.spool(r, sha256sum)
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	defer file.Close()

	release, ok := e.hold(ref, "import")
	if !ok {
		return ErrBusy
	}
	defer release()
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return err
	}
	if err := t.Import(ctx, in, version, file); err != nil {
		return err
	}
	return e.st.RecordVersion(ctx, ref, version, store.OriginImported, e.now())
}

// spool copies r to a temporary file, checking its size and sha256 on the way. The caller removes and closes the file.
func (e *Engine) spool(r io.Reader, want string) (*os.File, error) {
	dir := ""
	if e.o.DataDir != "" {
		dir = filepath.Join(e.o.DataDir, "tmp")
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return nil, err
		}
	}
	file, err := os.CreateTemp(dir, "import-*.tar")
	if err != nil {
		return nil, err
	}
	fail := func(err error) (*os.File, error) {
		file.Close()
		os.Remove(file.Name())
		return nil, err
	}
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(file, h), io.LimitReader(r, maxImportBytes+1))
	switch {
	case err != nil:
		return fail(err)
	case n > maxImportBytes:
		return fail(ErrArchiveTooLarge)
	case !strings.EqualFold(hex.EncodeToString(h.Sum(nil)), strings.TrimSpace(want)):
		return fail(ErrChecksum)
	}
	return file, nil
}

// Export streams the image of the version, which only a server that built or received it has.
func (c *containerActivator) Export(ctx context.Context, in Instance, version string) (io.ReadCloser, error) {
	local, err := c.e.st.BuiltHere(ctx, in.Ref, version)
	if err != nil {
		return nil, err
	}
	if !local {
		return nil, ErrNoVersion
	}
	rc, err := c.e.eng.SaveImage(ctx, version)
	if docker.IsNotFound(err) {
		return nil, ErrNoVersion
	}
	return rc, err
}

// Import loads the archive as the image of the version. The archive must hold exactly that one image under exactly that
// name (its manifest is read before anything is loaded): a sender cannot give this server the image of another service,
// nor replace a registry image of the same repository under another tag.
func (c *containerActivator) Import(ctx context.Context, in Instance, version string, file io.ReadSeeker) error {
	repo, tag := splitImage(version)
	if want, _ := repository(in); repo != want || strings.Contains(version, "@") || !validTagOrDigest(tag) {
		return fmt.Errorf("%w: %s is not a tag of %s", ErrInvalidTarget, version, want)
	}
	if err := c.checkArchive(ctx, file, version); err != nil {
		return err
	}
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return err
	}
	if err := c.e.eng.LoadImage(ctx, file); err != nil {
		return fmt.Errorf("load the image: %w", err)
	}
	if _, err := c.e.eng.ImageRepoDigests(ctx, version); err != nil {
		if docker.IsNotFound(err) {
			return fmt.Errorf("%w: loading it did not create %s", ErrBadArchive, version)
		}
		return err
	}
	return nil
}

// maxManifest bounds what is read of an archive's manifest.json and of its image config: they name a few layers and
// settings, never megabytes.
const maxManifest = 1 << 20

// checkArchive reads the archive's manifest.json (docker save writes one, also with the containerd image store) and
// requires it to tag exactly one image, with exactly ref. Then it reads the image config the manifest points at, and
// requires the image to be for the platform the engine runs. It reads the file twice because tar gives no order between
// the manifest and the config.
func (c *containerActivator) checkArchive(ctx context.Context, file io.ReadSeeker, ref string) error {
	configPath, err := manifestConfig(file, ref)
	if err != nil {
		return err
	}
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return err
	}
	osName, arch, err := imagePlatform(file, configPath)
	if err != nil {
		return err
	}
	info, err := c.e.eng.Info(ctx)
	if err != nil {
		return fmt.Errorf("read the engine's platform: %w", err)
	}
	if info.OSType == "" || info.Arch == "" {
		return nil // an engine that does not say what it runs cannot be checked against
	}
	if osName != info.OSType || arch != info.Arch {
		return &PlatformError{Image: osName + "/" + arch, Engine: info.OSType + "/" + info.Arch}
	}
	return nil
}

// manifestConfig returns the path, inside the archive, of the image config the manifest.json names for ref.
func manifestConfig(r io.Reader, ref string) (string, error) {
	tr := tar.NewReader(r)
	for {
		h, err := tr.Next()
		if errors.Is(err, io.EOF) {
			return "", fmt.Errorf("%w: no manifest.json in it", ErrBadArchive)
		}
		if err != nil {
			return "", fmt.Errorf("%w: %v", ErrBadArchive, err)
		}
		if h.Name != "manifest.json" {
			continue
		}
		var m []struct {
			Config   string   `json:"Config"`
			RepoTags []string `json:"RepoTags"`
		}
		if err := json.NewDecoder(io.LimitReader(tr, maxManifest)).Decode(&m); err != nil {
			return "", fmt.Errorf("%w: unreadable manifest.json", ErrBadArchive)
		}
		if len(m) != 1 || len(m[0].RepoTags) != 1 || m[0].RepoTags[0] != ref {
			return "", fmt.Errorf("%w: it must hold exactly the image %s", ErrBadArchive, ref)
		}
		if m[0].Config == "" {
			return "", fmt.Errorf("%w: its manifest.json names no image config", ErrBadArchive)
		}
		return m[0].Config, nil
	}
}

// imagePlatform reads the os and architecture of the image config stored at path in the archive. The archive is
// untrusted: the entry may be missing or not JSON, and a platform the config does not state is refused rather than
// guessed.
func imagePlatform(r io.Reader, path string) (osName, arch string, err error) {
	tr := tar.NewReader(r)
	for {
		h, err := tr.Next()
		if errors.Is(err, io.EOF) {
			return "", "", fmt.Errorf("%w: the image config %s is not in it", ErrBadArchive, path)
		}
		if err != nil {
			return "", "", fmt.Errorf("%w: %v", ErrBadArchive, err)
		}
		if h.Name != path {
			continue
		}
		var c struct {
			OS           string `json:"os"`
			Architecture string `json:"architecture"`
		}
		if err := json.NewDecoder(io.LimitReader(tr, maxManifest)).Decode(&c); err != nil {
			return "", "", fmt.Errorf("%w: unreadable image config", ErrBadArchive)
		}
		if c.OS == "" || c.Architecture == "" {
			return "", "", fmt.Errorf("%w: its image config does not say which platform it is for", ErrBadArchive)
		}
		return c.OS, c.Architecture, nil
	}
}
