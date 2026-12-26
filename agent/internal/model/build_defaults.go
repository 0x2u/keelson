package model

import (
	"slices"
	"time"
)

// Limits and defaults of a build.
const (
	DefaultBuildTimeout    = 15 * time.Minute
	MaxBuildTimeout        = time.Hour
	DefaultBuildMemory     = 2 << 30
	DefaultBuildCPUs       = 2.0
	MaxBuildCPUs           = 256.0
	DefaultBuildMaxSource  = 512 << 20
	MaxBuildMaxSource      = 8 << 30
	DefaultBuildDockerfile = "Dockerfile"
	DefaultBuildContext    = "."
	// BuildNetworkHost runs a build's containers on the server's own network.
	BuildNetworkHost = "host"
)

// defaultSourceHosts are the hosts a build may download its source from when nothing else is said: the GitHub API, which
// redirects to the codeload host.
var defaultSourceHosts = []string{"api.github.com", "codeload.github.com"}

// DefaultSourceHosts returns the hosts a source may be downloaded from by default. The caller may keep the slice.
func DefaultSourceHosts() []string { return slices.Clone(defaultSourceHosts) }

// TimeoutFor bounds the whole build, source download included.
func (b *Build) TimeoutFor() time.Duration {
	if b.Timeout == nil {
		return DefaultBuildTimeout
	}
	return b.Timeout.Std()
}

// MemoryBytes is the memory cap of the build's containers.
func (b *Build) MemoryBytes() int64 {
	if b.Memory == nil {
		return DefaultBuildMemory
	}
	return b.Memory.Bytes()
}

// CPUCount is the CPU cap of the build, in cores.
func (b *Build) CPUCount() float64 {
	if b.CPUs == nil {
		return DefaultBuildCPUs
	}
	return *b.CPUs
}

// MaxSourceBytes is the largest accepted source archive.
func (b *Build) MaxSourceBytes() int64 {
	if b.MaxSource == nil {
		return DefaultBuildMaxSource
	}
	return b.MaxSource.Bytes()
}

// SourceHostList is where the source may be downloaded from.
func (b *Build) SourceHostList() []string {
	if len(b.SourceHosts) == 0 {
		return DefaultSourceHosts()
	}
	return slices.Clone(b.SourceHosts)
}

// ContextDir is the directory of the repository sent to Docker as the build context.
func (b *Build) ContextDir() string {
	if b.Context == "" {
		return DefaultBuildContext
	}
	return b.Context
}

// DockerfilePath is the Dockerfile the build uses: the generated one with a preset, the configured one (inside the
// context) without.
func (b *Build) DockerfilePath() string {
	switch {
	case b.Preset != "":
		return PresetDockerfile
	case b.Dockerfile == "":
		return DefaultBuildDockerfile
	}
	return b.Dockerfile
}

// ---- presets ------------------------------------------------------------------------------------------------------

// The build presets: the agent writes the Dockerfile itself, so a repository without one can be built. A preset is chosen
// by the operator, never detected.
const (
	PresetNextJS = "nextjs"
	PresetNode   = "node"
	PresetVite   = "vite"
	PresetStatic = "static"
	PresetPython = "python"
	PresetGo     = "go"
	PresetPHP    = "php"

	// PresetDockerfile is where the generated Dockerfile lives in the build context. A repository that already has a file
	// of this name is refused: a repository file is never overwritten.
	PresetDockerfile = ".keelson.Dockerfile"

	// DefaultPresetNode is the Node.js major version of the generated images.
	DefaultPresetNode = "22"
	// MinPresetNode is the oldest Node.js major version accepted.
	MinPresetNode = 18
	// DefaultPresetPython is the Python version of the generated images. Not the newest: requirements that were pinned a while
	// ago have nothing ready for it, and do not always compile.
	DefaultPresetPython = "3.12"
	// DefaultPresetPHP is the PHP version of the generated images.
	DefaultPresetPHP = "8.4"
	// KeptDir is where the image of a preset looks for the files `keep` names: a volume is mounted there.
	KeptDir = "/data"
	// DefaultPresetOutputDir is where Vite and most build tools write the site.
	DefaultPresetOutputDir = "dist"
)

// Presets are the values of build.preset, in the order the dashboard shows them.
var Presets = []string{PresetNextJS, PresetNode, PresetVite, PresetStatic, PresetPython, PresetGo, PresetPHP}

// presetOptions say which tuning options each preset reads.
var presetOptions = map[string][]string{
	PresetNextJS: {"install", "build_command", "start", "node", "standalone", "keep"},
	PresetNode:   {"install", "build_command", "start", "node", "keep"},
	PresetVite:   {"install", "build_command", "output_dir", "node", "spa"},
	PresetStatic: {"install", "build_command", "output_dir", "node", "spa"},
	PresetPython: {"install", "build_command", "start", "python", "keep"},
	PresetGo:     {"install", "build_command", "start", "keep"},
	PresetPHP:    {"install", "build_command", "start", "php", "node", "output_dir", "keep"},
}

// ValidPreset reports whether p is a preset name.
func ValidPreset(p string) bool {
	_, ok := presetOptions[p]
	return ok
}

// PresetOptions lists the tuning keys a preset reads, nil for a name that is not a preset.
func PresetOptions(preset string) []string { return slices.Clone(presetOptions[preset]) }

// HasBuildStage says whether the generated image builds something before running it: always, except for static, which only
// does when it was given a build command.
func (b *Build) HasBuildStage() bool { return b.Preset != PresetStatic || b.BuildCommand != "" }

// SPAEnabled says whether unknown paths of a Vite or static site answer with /index.html (the default).
func (b *Build) SPAEnabled() bool { return b.SPA == nil || *b.SPA }

// NodeVersion is the Node.js major version of the generated image.
func (b *Build) NodeVersion() string {
	if b.Node == "" {
		return DefaultPresetNode
	}
	return b.Node
}

// PythonVersion is the Python version of the generated image.
func (b *Build) PythonVersion() string {
	if b.Python == "" {
		return DefaultPresetPython
	}
	return b.Python
}

// PHPVersion is the PHP version of the generated image.
func (b *Build) PHPVersion() string {
	if b.PHP == "" {
		return DefaultPresetPHP
	}
	return b.PHP
}

// OutputDirectory is where a Vite or static build writes the site.
func (b *Build) OutputDirectory() string {
	if b.OutputDir == "" {
		return DefaultPresetOutputDir
	}
	return b.OutputDir
}

// PresetPort is the container port the generated image listens on: the declared port, or the preset's default when the
// service has none (it is then not published, or the agent tells the container its host port through the environment).
func PresetPort(preset string, declared int) int {
	switch {
	case declared > 0:
		return declared
	case preset == PresetNextJS || preset == PresetNode:
		return 3000
	}
	return 8080
}
