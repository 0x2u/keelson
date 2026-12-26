package imagewatch

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

const (
	// askTimeout bounds everything asked about one image.
	askTimeout = time.Minute
	// maxPages bounds a list of tags, a thousand a page: the longest lists of public images are around ten thousand.
	maxPages = 30
	maxBody  = 8 << 20
)

// errUnlisted is what a registry says of an image it does not have, or does not show without a login: it answers the same
// for both.
var errUnlisted = errors.New("the registry does not show this image")

// errBusy is a registry that limits requests. The limit may be shared: one that stands in front of Docker Hub has one for all
// who ask it.
func errBusy(host string) error {
	return fmt.Errorf("%s limits how often it is asked, and refused this time", host)
}

// Credentials gives the login for a registry host, ok false when there is none.
type Credentials interface {
	Credentials(host string) (username, password string, ok bool, err error)
}

// reference is an image name as its registry knows it.
type reference struct {
	// host is the registry as an operator writes it, api where it answers.
	host, api, repo, tag string
}

// parseReference reads an image name. It is false for a name with a digest, which no update can move.
func parseReference(name string) (reference, bool) {
	if strings.Contains(name, "@") || strings.HasPrefix(name, "sha256:") {
		return reference{}, false
	}
	r := reference{host: "docker.io", api: "registry-1.docker.io", repo: name, tag: "latest"}
	if i := strings.LastIndex(name, ":"); i > strings.LastIndex(name, "/") {
		r.repo, r.tag = name[:i], name[i+1:]
	}
	if first, rest, found := strings.Cut(r.repo, "/"); found && (strings.ContainsAny(first, ".:") || first == "localhost") {
		r.repo = rest
		if first != "docker.io" && first != "index.docker.io" && first != "registry-1.docker.io" {
			r.host, r.api = first, first
		}
	}
	if r.host == "docker.io" && !strings.Contains(r.repo, "/") {
		r.repo = "library/" + r.repo
	}
	return r, r.repo != "" && r.tag != ""
}

// session asks one registry about one repository, with the token it gives for that.
type session struct {
	hc    *http.Client
	creds Credentials
	ref   reference
	auth  string
	login bool
}

// manifestTypes are the forms an image has in a registry. A list of platforms comes first: its digest is the one the engine
// remembers after a pull.
const manifestTypes = "application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json"

var digestPattern = regexp.MustCompile(`^sha256:[0-9a-f]{64}$`)

// digest is what the tag names now. A HEAD request is not a pull: registries that count pulls do not count it.
func (s *session) digest(ctx context.Context) (string, error) {
	resp, err := s.do(ctx, http.MethodHead, s.base()+"/manifests/"+url.PathEscape(s.ref.tag), manifestTypes)
	if err != nil {
		return "", err
	}
	resp.Body.Close()
	d := resp.Header.Get("Docker-Content-Digest")
	if !digestPattern.MatchString(d) {
		return "", errors.New("the registry did not say which image the tag names")
	}
	return d, nil
}

var nextPage = regexp.MustCompile(`^<([^>]+)>;\s*rel="?next"?`)

// tags lists the tags of the repository.
func (s *session) tags(ctx context.Context) ([]string, error) {
	var out []string
	at := s.base() + "/tags/list?n=1000"
	for range maxPages {
		resp, err := s.do(ctx, http.MethodGet, at, "application/json")
		if err != nil {
			return nil, err
		}
		var page struct {
			Tags []string `json:"tags"`
		}
		err = json.NewDecoder(io.LimitReader(resp.Body, maxBody)).Decode(&page)
		resp.Body.Close()
		if err != nil {
			return nil, errors.New("the registry's list of tags could not be read")
		}
		out = append(out, page.Tags...)
		m := nextPage.FindStringSubmatch(resp.Header.Get("Link"))
		if m == nil {
			break
		}
		here, err := url.Parse(at)
		if err != nil {
			return nil, err
		}
		next, err := here.Parse(m[1])
		if err != nil || next.Scheme != here.Scheme || next.Host != here.Host {
			return nil, errors.New("the registry's list of tags continues on another host")
		}
		at = next.String()
	}
	return out, nil
}

func (s *session) base() string { return "https://" + s.ref.api + "/v2/" + s.ref.repo }

// do sends a request, logging in when the registry asks for it. The answer is a 200, whose body the caller closes.
func (s *session) do(ctx context.Context, method, at, accept string) (*http.Response, error) {
	for {
		resp, err := s.send(ctx, method, at, accept, s.auth)
		if err != nil {
			return nil, err
		}
		if resp.StatusCode == http.StatusOK {
			return resp, nil
		}
		resp.Body.Close()
		switch {
		case resp.StatusCode == http.StatusUnauthorized && s.auth == "":
			if err := s.authorize(ctx, resp.Header.Get("WWW-Authenticate")); err != nil {
				return nil, err
			}
			continue
		case resp.StatusCode == http.StatusNotFound:
			return nil, errUnlisted
		case resp.StatusCode == http.StatusUnauthorized, resp.StatusCode == http.StatusForbidden:
			if s.login {
				return nil, fmt.Errorf("%s refused the login of this server", s.ref.host)
			}
			return nil, errUnlisted
		case resp.StatusCode == http.StatusTooManyRequests:
			return nil, errBusy(s.ref.host)
		}
		return nil, fmt.Errorf("%s answered %d", s.ref.host, resp.StatusCode)
	}
}

func (s *session) send(ctx context.Context, method, at, accept, auth string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, method, at, nil)
	if err != nil {
		return nil, errors.New("the name of the image makes no address")
	}
	req.Header.Set("Accept", accept)
	if auth != "" {
		req.Header.Set("Authorization", auth)
	}
	resp, err := s.hc.Do(req)
	if err != nil {
		var ue *url.Error
		if errors.As(err, &ue) {
			err = ue.Err // the address in it says nothing the name of the image does not
		}
		return nil, fmt.Errorf("%s did not answer: %w", req.URL.Host, err)
	}
	return resp, nil
}

var challengeParam = regexp.MustCompile(`(\w+)="([^"]*)"`)

// authorize answers the registry's challenge: a login as it is, or the token of the service the registry names, which is asked
// for even without a login. Like the engine, it sends the login only over https.
func (s *session) authorize(ctx context.Context, challenge string) error {
	user, pass, ok, err := s.creds.Credentials(s.ref.host)
	if err != nil {
		return fmt.Errorf("the login of %s could not be read", s.ref.host)
	}
	s.login = ok
	basic := ""
	if ok {
		r := http.Request{Header: http.Header{}}
		r.SetBasicAuth(user, pass)
		basic = r.Header.Get("Authorization")
	}
	kind, _, _ := strings.Cut(challenge, " ")
	switch strings.ToLower(kind) {
	case "basic":
		if !ok {
			return errUnlisted
		}
		s.auth = basic
		return nil
	case "bearer":
	default:
		return fmt.Errorf("%s asks for a login of a kind the agent does not know", s.ref.host)
	}
	params := map[string]string{}
	for _, m := range challengeParam.FindAllStringSubmatch(challenge, -1) {
		params[strings.ToLower(m[1])] = m[2]
	}
	realm, err := url.Parse(params["realm"])
	if err != nil || realm.Scheme != "https" || realm.Host == "" {
		return fmt.Errorf("%s asks for a login at an address the agent does not trust", s.ref.host)
	}
	q := realm.Query()
	if params["service"] != "" {
		q.Set("service", params["service"])
	}
	q.Set("scope", "repository:"+s.ref.repo+":pull")
	realm.RawQuery = q.Encode()
	resp, err := s.send(ctx, http.MethodGet, realm.String(), "application/json", basic)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	switch {
	case resp.StatusCode == http.StatusOK:
	case resp.StatusCode == http.StatusTooManyRequests:
		return errBusy(realm.Host)
	case ok:
		return fmt.Errorf("%s refused the login of this server", s.ref.host)
	case resp.StatusCode < 500:
		return errUnlisted
	default:
		return fmt.Errorf("%s answered %d", realm.Host, resp.StatusCode)
	}
	var t struct {
		Token       string `json:"token"`
		AccessToken string `json:"access_token"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, maxBody)).Decode(&t); err != nil || t.Token+t.AccessToken == "" {
		return fmt.Errorf("%s gave no token", realm.Host)
	}
	if t.Token == "" {
		t.Token = t.AccessToken
	}
	s.auth = "Bearer " + t.Token
	return nil
}

// newClient is the client the registries are asked with. A redirect away from https is refused.
func newClient() *http.Client {
	return &http.Client{CheckRedirect: func(req *http.Request, via []*http.Request) error {
		if req.URL.Scheme != "https" || len(via) >= 5 {
			return http.ErrUseLastResponse
		}
		return nil
	}}
}
