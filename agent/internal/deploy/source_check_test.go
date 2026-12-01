package deploy

import (
	"errors"
	"testing"

	"github.com/0x2u/keelson/agent/internal/build"
	"github.com/0x2u/keelson/agent/internal/model"
)

func TestASourceMustBeTheArchiveOfTheProjectsOwnRepository(t *testing.T) {
	sha := "0123456789abcdef0123456789abcdef01234567"
	withRepo := Instance{Instance: model.Instance{Project: &model.Project{Source: &model.Source{Repo: "Acme/Shop"}}}}
	noRepo := Instance{Instance: model.Instance{Project: &model.Project{Source: &model.Source{Dir: "/srv/shop"}}}}
	src := func(u string) Request { return Request{SHA: sha, Source: build.Source{URL: u, Token: "t"}} }
	cases := []struct {
		name string
		in   Instance
		req  Request
		ok   bool
	}{
		{"no source is not checked", withRepo, Request{SHA: sha}, true},
		{"the API archive of the repository, in any case", withRepo, src("https://api.github.com/repos/acme/SHOP/tarball/" + sha), true},
		{"the download host path of the repository", withRepo, src("https://codeload.github.com/acme/shop/tar.gz/" + sha), true},
		{"another repository", withRepo, src("https://api.github.com/repos/evil/shop/tarball/" + sha), false},
		{"a repository whose name only starts the same", withRepo, src("https://api.github.com/repos/acme/shop-evil/tarball/" + sha), false},
		{"the repository name hidden in a branch of another", withRepo, src("https://api.github.com/repos/evil/x/tarball/acme/shop/y"), false},
		{"a relative path out of the repository", withRepo, src("https://api.github.com/repos/acme/shop/../../evil/x/tarball/" + sha), false},
		{"plain http", withRepo, src("http://api.github.com/repos/acme/shop/tarball/" + sha), false},
		{"a source without the commit it holds", withRepo, Request{Source: build.Source{URL: "https://api.github.com/repos/acme/shop/tarball/x"}}, false},
		{"a project that names no repository", noRepo, src("https://api.github.com/repos/acme/shop/tarball/" + sha), false},
	}
	for _, c := range cases {
		err := checkSource(c.in, c.req)
		if (err == nil) != c.ok {
			t.Errorf("%s: got %v, want ok=%v", c.name, err, c.ok)
		}
		if err != nil && !errors.Is(err, ErrInvalidTarget) {
			t.Errorf("%s: a refused source is an invalid target: %v", c.name, err)
		}
	}
}
