package deploy

import (
	"fmt"
	"net/url"
	"strings"
)

// checkSource refuses a source that is not the code of the project: a request may say where the archive of its commit is
// downloaded from, but never which repository it is. Without this check a credential that may deploy could point a build at
// any archive of an allowed host, and the agent would build and run someone else's code. The URL must be the archive of the
// repository the project's file names (source.repo), under the path the host uses for it: /repos/<repo>/ on the GitHub API,
// /<repo>/ on its download host. A request with a source also names the commit it is the archive of.
func checkSource(in Instance, req Request) error {
	if req.Source.URL == "" {
		return nil
	}
	if req.SHA == "" {
		return fmt.Errorf("%w: a source goes with the commit it holds: name it (sha)", ErrInvalidTarget)
	}
	repo := ""
	if in.Project != nil && in.Project.Source != nil {
		repo = strings.ToLower(strings.Trim(in.Project.Source.Repo, "/"))
	}
	if repo == "" {
		return fmt.Errorf("%w: the project names no source.repo, so no source can be accepted for it", ErrInvalidTarget)
	}
	u, err := url.Parse(req.Source.URL)
	if err != nil || u.Scheme != "https" {
		return fmt.Errorf("%w: the source must be an https URL", ErrInvalidTarget)
	}
	path := strings.ToLower(u.Path)
	for _, segment := range strings.Split(path, "/") {
		if segment == ".." || segment == "." {
			return fmt.Errorf("%w: the source URL has a relative path", ErrInvalidTarget)
		}
	}
	if !strings.HasPrefix(path, "/repos/"+repo+"/") && !strings.HasPrefix(path, "/"+repo+"/") {
		return fmt.Errorf("%w: the source is not an archive of the project's repository (%s)", ErrInvalidTarget, in.Project.Source.Repo)
	}
	return nil
}
