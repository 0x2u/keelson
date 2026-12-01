package deploy

import "github.com/0x2u/keelson/agent/internal/model"

// localTarget is the one publish target implemented: a versioned directory on this server, served by a route.
const localTarget = "local"

// localGlobs are the globs of every `local` publish target of a files service: what one version holds. Every other
// target is reserved and refused when the file loads, so none reaches an activator.
func localGlobs(f *model.Files) []string {
	var out []string
	for _, t := range f.Publish {
		if t.Target == localTarget {
			out = append(out, t.From...)
		}
	}
	return out
}
