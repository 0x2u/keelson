package api

import (
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net/http"
	"os"
	"strconv"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/model"
)

// MaxArtifactBytes is the size of the largest archive an import accepts.
const MaxArtifactBytes = 8 << 30

// HeaderSHA256 carries the hex SHA-256 of an exported archive.
const HeaderSHA256 = "X-Keelson-Sha256"

func (s *Server) artifactRoutes(h map[string]http.HandlerFunc) {
	h["POST /v2/artifacts/export"] = s.exportArtifact
	h["PUT /v2/artifacts/import"] = s.importArtifact
}

// artifactKindFits says the kind of artifact is what the service's kind makes: an image of a container, a version of a
// static or files service.
func artifactKindFits(kind apitypes.ArtifactKind, service string) bool {
	switch kind {
	case apitypes.ArtifactImage:
		return service == string(apitypes.KindContainer)
	case apitypes.ArtifactVersion:
		return service == string(apitypes.KindStatic) || service == string(apitypes.KindFiles)
	}
	return false
}

// exportArtifact streams an artifact to the caller. The archive is written to a file first: its SHA-256 and its size
// travel in the headers, ahead of the body, where the importing side can read them.
func (s *Server) exportArtifact(w http.ResponseWriter, r *http.Request) {
	var q apitypes.ArtifactParams
	if !decode(w, r, &q, true) {
		return
	}
	if !q.Ref.Valid() || q.Version == "" {
		writeError(w, apitypes.CodeInvalid, "ref and version name the artifact")
		return
	}
	c, cancel := reqCtx(r)
	in, err := s.lookup(c, q.Ref)
	cancel()
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if !artifactKindFits(q.Kind, in.Service.Kind) {
		writeError(w, apitypes.CodeInvalid, "a "+string(q.Kind)+" is not an artifact of a "+in.Service.Kind+" service")
		return
	}
	f, err := os.CreateTemp(s.d.DataDir, "export-*.tar")
	if err != nil {
		s.fail(w, r, err)
		return
	}
	defer os.Remove(f.Name())
	defer f.Close()
	sum := sha256.New()
	if err := s.d.Engine.ExportVersion(r.Context(), q.Ref, q.Version, io.MultiWriter(f, sum)); err != nil {
		s.fail(w, r, err)
		return
	}
	size, err := f.Seek(0, io.SeekCurrent)
	if err == nil {
		_, err = f.Seek(0, io.SeekStart)
	}
	if err != nil {
		s.fail(w, r, err)
		return
	}
	noteAudit(r, q.Ref.String()+" "+q.Version)
	h := w.Header()
	h.Set("Content-Type", "application/x-tar")
	h.Set("Content-Length", strconv.FormatInt(size, 10))
	h.Set(HeaderSHA256, hex.EncodeToString(sum.Sum(nil)))
	w.WriteHeader(http.StatusOK)
	_, _ = io.Copy(w, f)
}

// countingReader counts what is read through it.
type countingReader struct {
	r io.Reader
	n int64
}

func (c *countingReader) Read(p []byte) (int, error) {
	n, err := c.r.Read(p)
	c.n += int64(n)
	return n, err
}

// importArtifact receives an archive as the raw body and records it as a version of the service. The body is streamed: the
// importer checks it against the SHA-256 the signed query announces.
func (s *Server) importArtifact(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	p := apitypes.ArtifactParams{Ref: model.Ref{Project: q.Get("project"), Service: q.Get("service"), Env: q.Get("env")},
		Version: q.Get("version"), Kind: apitypes.ArtifactKind(q.Get("kind")), SHA256: q.Get("sha256")}
	if p.Ref.Env == "" {
		p.Ref.Env = model.EnvProduction
	}
	if !p.Ref.Valid() || p.Version == "" || (p.Kind != apitypes.ArtifactImage && p.Kind != apitypes.ArtifactVersion) {
		writeError(w, apitypes.CodeInvalid, "project, service, version and kind name the artifact")
		return
	}
	if p.SHA256 != "" {
		if b, err := hex.DecodeString(p.SHA256); err != nil || len(b) != sha256.Size {
			writeError(w, apitypes.CodeInvalid, "sha256 is the hex digest of the archive")
			return
		}
	}
	c, cancel := reqCtx(r)
	in, err := s.lookup(c, p.Ref)
	cancel()
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if !artifactKindFits(p.Kind, in.Service.Kind) {
		writeError(w, apitypes.CodeInvalid, "a "+string(p.Kind)+" is not an artifact of a "+in.Service.Kind+" service")
		return
	}
	existed, err := s.d.Store.BuiltHere(r.Context(), p.Ref, p.Version)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	body := &countingReader{r: http.MaxBytesReader(w, r.Body, MaxArtifactBytes)}
	if err := s.d.Engine.ImportVersion(r.Context(), p.Ref, p.Version, body, p.SHA256); err != nil {
		s.fail(w, r, err)
		return
	}
	noteAudit(r, p.Ref.String()+" "+p.Version)
	writeJSON(w, r, http.StatusOK, apitypes.ArtifactResult{ArtifactParams: p, Bytes: body.n, Existed: existed})
}
