// Package build builds a service's image on the agent's own host from its source: either an archive it downloads from a
// short-lived URL with a short-lived token, or a workspace directory that steps already ran in. It turns the source into
// a Docker build context, has the engine build and tag it "<image>:<commit sha>", and reports the output, bounded, as it
// goes. Builds share a counted queue: the deployment engine and the build steps of a recipe take their turn in it.
//
// Nothing here pushes an image, runs git, or needs the Docker CLI: the engine's own builder is driven through its API.
// Only the operator's project file decides what may be built (the service's build block), and a source can only come
// from the hosts that block lists.
package build

import (
	"context"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"sync"

	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
)

// Output bounds: the build log keeps its first lines as they come, then only the last ones.
const (
	maxLiveLines = 2000
	maxLiveBytes = 256 << 10
	maxTailLines = 2000
	maxTailBytes = 256 << 10

	// unpackedFactor is how many times the archive's own size its files may add up to.
	unpackedFactor = 8
)

// UnpackedLimit is how many bytes the files of a source archive of at most maxSource bytes may add up to.
func UnpackedLimit(maxSource int64) int64 { return maxSource * unpackedFactor }

// Errors of a build request.
var (
	ErrBadSHA   = errors.New("sha must be 40 lowercase hexadecimal characters")
	ErrNoConfig = errors.New("the service has no build block")
)

var shaPattern = regexp.MustCompile(`^[0-9a-f]{40}$`)

// ValidSHA reports whether s is a full commit hash.
func ValidSHA(s string) bool { return shaPattern.MatchString(s) }

// Engine is the part of the Docker engine a build needs.
type Engine interface {
	Build(ctx context.Context, opt docker.BuildOptions, buildContext io.Reader, out func(line string)) error
}

// Request is one build.
type Request struct {
	// Image is the repository the result is tagged with.
	Image string
	// SHA is the commit; the tag of the result.
	SHA string
	// Config is the service's build block.
	Config *model.Build
	// Source is where the archive comes from. Not used when Dir is set.
	Source Source
	// Dir, when set, is the directory the context is cut from: a workspace the steps ran in. Nothing is downloaded.
	Dir string
	// Args are build arguments set through the agent's API, merged under the build block's own (which win). They may
	// hold values the operator would rather not see: they never reach emit, an error or a log (see scrubbed).
	Args map[string]string
	// Port and HealthPath are the service's port and health path: the image a preset generates listens on the port and
	// its HEALTHCHECK requests the path.
	Port       int
	HealthPath string
	// Network, when set, overrides the build block's `network`: the engine resolves it for the service (the one that
	// reaches its managed database, with `database: true`).
	Network string
}

// BuildNetwork is the network the build's containers run on: the request's own, else the build block's, else the
// engine's default bridge.
func (r Request) BuildNetwork() string {
	if r.Network != "" {
		return r.Network
	}
	return r.Config.Network
}

// Ref is the reference the build produces.
func (r Request) Ref() string { return r.Image + ":" + r.SHA }

// BuildingLine is the progress line that says the source is downloaded and the image build starts: a deployment moves
// from its source phase to its build phase on it.
func BuildingLine(ref string) string { return "building " + ref }

// Emit receives the progress of a build: a level ("info", "warn", "error") and a line.
type Emit func(level, msg string)

// Builder runs builds, as many at once as it has slots.
type Builder struct {
	eng Engine
	// platformEng builds the services that name a platform; nil: eng does.
	platformEng Engine
	http        *http.Client
	slots       *slots
	// gate is held by every build for as long as it uses the build cache, and whole by what removes from it (see Idle).
	gate sync.RWMutex
	// built has a value when a build ended since the cache was last looked at (see KeepCache).
	built chan struct{}
}

// NewBuilder returns a Builder that builds with eng: up to parallel builds at once, up to queue more waiting for a slot
// (see Acquire).
func NewBuilder(eng Engine, parallel, queue int) *Builder {
	return &Builder{eng: eng, http: defaultHTTPClient(), slots: newSlots(parallel, queue), built: make(chan struct{}, 1)}
}

// UsePlatformEngine sets the engine that builds when the service asks for a platform (build.platform): the engine's
// own classic builder cannot do that everywhere (see docker.CLI).
func (b *Builder) UsePlatformEngine(eng Engine) { b.platformEng = eng }

// Validate checks what can be checked before a build starts, so a bad request is refused instead of recorded as a
// failed build: the commit, the service's build block, the source URL and token.
func (b *Builder) Validate(req Request) error {
	switch {
	case !ValidSHA(req.SHA):
		return ErrBadSHA
	case req.Config == nil:
		return ErrNoConfig
	case req.Dir != "":
		return nil
	}
	_, err := b.validateSource(req.Source, req.Config.SourceHostList())
	return err
}

// Build downloads the source (or reads the workspace directory), builds it and returns the reference it was tagged
// with. The caller holds a slot (Acquire). It reports progress to emit; the engine's output is bounded (the last lines
// are always kept). On any failure nothing is tagged, so whatever serves is untouched. The token never reaches emit, a
// log or an error.
func (b *Builder) Build(ctx context.Context, req Request, emit Emit) (ref string, err error) {
	values := scrubbed(req.Args)
	if req.Source.Token != "" {
		values = append(values, req.Source.Token)
	}
	say := func(level, msg string) { emit(level, scrub(msg, values)) }
	defer func() {
		if err != nil {
			if msg := scrub(err.Error(), values); msg != err.Error() {
				err = &scrubbedError{msg: msg, err: err}
			}
		}
	}()

	if err := b.Validate(req); err != nil {
		return "", err
	}
	cfg := req.Config
	ref = req.Ref()

	// Before the timeout starts: waiting for a prune to end is not the build's time.
	b.gate.RLock()
	defer func() {
		b.gate.RUnlock()
		select {
		case b.built <- struct{}{}:
		default:
		}
	}()

	ctx, cancel := context.WithTimeout(ctx, cfg.TimeoutFor())
	defer cancel()
	fail := func(err error) (string, error) {
		switch {
		case errors.Is(context.Cause(ctx), context.DeadlineExceeded):
			return "", fmt.Errorf("build timed out after %s", cfg.TimeoutFor())
		case ctx.Err() != nil:
			return "", errors.New("build canceled")
		}
		return "", err
	}

	// The arguments the build really gets: the stored build variables under the project file's own. The generated
	// Dockerfile of a preset must declare every one of them, or Docker would ignore the ones that come from the store.
	args := mergedArgs(req.Args, cfg.Args)
	opts := archiveOptions{
		Context: cfg.ContextDir(), Dockerfile: cfg.DockerfilePath(), MaxUnpacked: UnpackedLimit(cfg.MaxSourceBytes()),
	}
	if cfg.Preset != "" {
		names := argNames(args)
		opts.Generate = func(root map[string]bool) ([]contextFile, error) {
			return presetFiles(presetInput{Build: cfg, Port: req.Port, HealthPath: req.HealthPath, Args: names, Root: root})
		}
	}
	var produce func(w io.Writer) error
	if req.Dir != "" {
		produce = func(w io.Writer) error { return dirContext(w, req.Dir, opts) }
	} else {
		say("info", "downloading source from "+req.Source.Host())
		body, err := b.fetch(ctx, req.Source, cfg.SourceHostList(), cfg.MaxSourceBytes())
		if err != nil {
			return fail(err)
		}
		defer body.Close()
		produce = func(w io.Writer) error { return buildContext(w, body, opts) }
	}

	say("info", BuildingLine(ref))
	log := newOutput(say)
	defer log.finish()
	eng := b.eng
	if cfg.Platform != "" && b.platformEng != nil {
		eng = b.platformEng
	}
	if err := b.run(ctx, eng, docker.BuildOptions{
		Tag: ref, Dockerfile: cfg.DockerfilePath(), Target: cfg.Target, Args: args,
		Labels:      map[string]string{"org.opencontainers.image.revision": req.SHA, model.LabelBuilt: "true"},
		MemoryBytes: cfg.MemoryBytes(), CPUs: cfg.CPUCount(), Network: req.BuildNetwork(), Platform: cfg.Platform,
	}, produce, log); err != nil {
		return fail(err)
	}
	say("info", "built "+ref)
	return ref, nil
}

// scrub replaces every one of values in s.
func scrub(s string, values []string) string {
	for _, v := range values {
		s = strings.ReplaceAll(s, v, redacted)
	}
	return s
}

// minScrubbed is the shortest argument value removed from the build output. A shorter one ("true", "3000") would
// garble the log wherever it happens to appear, and is no secret anyway: build arguments are not a place for secrets.
const minScrubbed = 6

// scrubbed returns the values of args to remove from the output, longest first, so a value that contains another is
// removed whole.
func scrubbed(args map[string]string) []string {
	var out []string
	for _, v := range args {
		if len(v) >= minScrubbed {
			out = append(out, v)
		}
	}
	sort.Slice(out, func(i, j int) bool { return len(out[i]) > len(out[j]) })
	return out
}

// mergedArgs is the build arguments of a build: those set through the API, overridden by the build block's.
func mergedArgs(managed, file map[string]string) map[string]string {
	if len(managed) == 0 {
		return file
	}
	args := make(map[string]string, len(managed)+len(file))
	maps.Copy(args, managed)
	maps.Copy(args, file)
	return args
}

// output hands build lines to emit as they come, up to a bound; beyond it only the last lines are kept, and written
// by finish. The log of a build that failed late thus still ends with the reason.
type output struct {
	emit        func(level, msg string)
	liveLines   int
	liveBytes   int
	tail        []string
	tailBytes   int
	dropped     int
	overflowing bool
}

func newOutput(emit func(level, msg string)) *output { return &output{emit: emit} }

func (o *output) add(line string) {
	if !o.overflowing {
		if o.liveLines < maxLiveLines && o.liveBytes+len(line) <= maxLiveBytes {
			o.liveLines++
			o.liveBytes += len(line)
			o.emit("info", line)
			return
		}
		o.overflowing = true
	}
	o.tail = append(o.tail, line)
	o.tailBytes += len(line)
	for len(o.tail) > maxTailLines || o.tailBytes > maxTailBytes {
		o.tailBytes -= len(o.tail[0])
		o.tail = o.tail[1:]
		o.dropped++
	}
}

func (o *output) finish() {
	if !o.overflowing {
		return
	}
	if o.dropped > 0 {
		o.emit("warn", fmt.Sprintf("build output truncated: %d lines omitted, the last %d follow", o.dropped, len(o.tail)))
	}
	for _, l := range o.tail {
		o.emit("info", l)
	}
	o.tail = nil
}

// scrubbedError is an error whose text had the token removed; it keeps the chain for errors.Is.
type scrubbedError struct {
	msg string
	err error
}

func (e *scrubbedError) Error() string { return e.msg }
func (e *scrubbedError) Unwrap() error { return e.err }
