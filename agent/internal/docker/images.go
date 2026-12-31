package docker

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"slices"
)

// Image is a local image as the engine lists it.
type Image struct {
	ID          string   `json:"Id"`
	RepoTags    []string `json:"RepoTags"`
	RepoDigests []string `json:"RepoDigests"`
	Created     int64    `json:"Created"`
}

// ListImages lists the local images of one repository (the name without tag or digest).
func (c *Client) ListImages(ctx context.Context, repo string) ([]Image, error) {
	filters, err := json.Marshal(map[string][]string{"reference": {repo}})
	if err != nil {
		return nil, err
	}
	var out []Image
	if err := c.getJSON(ctx, "/images/json", url.Values{"filters": {string(filters)}}, &out); err != nil {
		return nil, err
	}
	return out, nil
}

// ListDanglingImages lists the images that have no tag and no child image: what a multi-stage build leaves behind (each
// stage but the last) and what a re-tagged image becomes. The engine's own "image prune" removes the same set.
func (c *Client) ListDanglingImages(ctx context.Context) ([]Image, error) {
	filters, err := json.Marshal(map[string][]string{"dangling": {"true"}})
	if err != nil {
		return nil, err
	}
	var out []Image
	if err := c.getJSON(ctx, "/images/json", url.Values{"filters": {string(filters)}}, &out); err != nil {
		return nil, err
	}
	return out, nil
}

// ImageRepoDigests returns the registry digests an image is known by ("repo@sha256:..."): what a deployment must be given
// to run exactly this image elsewhere, whatever its tag says later. A locally built image has none.
func (c *Client) ImageRepoDigests(ctx context.Context, id string) ([]string, error) {
	if !imageRef.MatchString(id) {
		return nil, ErrInvalidImageRef
	}
	var out struct {
		RepoDigests []string `json:"RepoDigests"`
	}
	if err := c.getJSON(ctx, "/images/"+id+"/json", nil, &out); err != nil {
		return nil, err
	}
	return out.RepoDigests, nil
}

// ImageID is the engine's own identifier of an image, "sha256:..." of its content: what a container names its image by.
func (c *Client) ImageID(ctx context.Context, ref string) (string, error) {
	if !imageRef.MatchString(ref) {
		return "", ErrInvalidImageRef
	}
	var out struct {
		ID string `json:"Id"`
	}
	if err := c.getJSON(ctx, "/images/"+ref+"/json", nil, &out); err != nil {
		return "", err
	}
	return out.ID, nil
}

// ImageEnv returns the environment an image sets (its ENV lines, "NAME=value"): what every container of it has without
// being told.
func (c *Client) ImageEnv(ctx context.Context, id string) ([]string, error) {
	if !imageRef.MatchString(id) {
		return nil, ErrInvalidImageRef
	}
	var out struct {
		Config struct {
			Env []string `json:"Env"`
		} `json:"Config"`
	}
	if err := c.getJSON(ctx, "/images/"+id+"/json", nil, &out); err != nil {
		return nil, err
	}
	return out.Config.Env, nil
}

var imageRef = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,254}$`)

// ErrInvalidImageRef is returned for an image reference that could not be one.
var ErrInvalidImageRef = errors.New("docker: invalid image reference")

// ErrImageInUse is returned when the engine refuses to remove an image a container uses.
var ErrImageInUse = errors.New("docker: image is in use")

// RemoveImage removes a tag or a digest reference (repo:tag or repo@sha256:...), or an untagged image by its id. The
// engine deletes the image itself only when no other reference and no container uses it, and never forces: an image in
// use is reported, not removed.
//
// With the image go the build steps under it that nothing else needs. The agent walks them itself: an engine that keeps
// its images in containerd removes the steps other images are built on too, and from then on, a step being missing, removes
// only the last step of those images and leaves the rest, gigabytes per build, on the disk.
func (a *Admin) RemoveImage(ctx context.Context, ref string) error {
	if !imageRef.MatchString(ref) {
		return ErrInvalidImageRef
	}
	var img struct {
		ID     string `json:"Id"`
		Parent string `json:"Parent"`
	}
	if err := a.getJSON(ctx, "/images/"+ref+"/json", nil, &img); err != nil {
		if IsNotFound(err) {
			return nil
		}
		return err
	}
	deleted, err := a.deleteImage(ctx, ref)
	if err != nil || img.Parent == "" || !slices.Contains(deleted, img.ID) {
		return err
	}
	if err := a.removeUnusedSteps(ctx, img.Parent); err != nil {
		return fmt.Errorf("remove the build steps under %s: %w", ref, err)
	}
	return nil
}

// deleteImage removes one reference, or one untagged image, and nothing under it. It returns the ids of the images that
// are gone: none when another reference still holds the image, or when it was not there.
func (a *Admin) deleteImage(ctx context.Context, ref string) ([]string, error) {
	resp, err := request(ctx, a.hc, http.MethodDelete, "/images/"+ref, url.Values{"force": {"0"}, "noprune": {"1"}}, nil, nil)
	if err != nil {
		var de *Error
		if errors.As(err, &de) && de.Status == http.StatusConflict {
			return nil, ErrImageInUse
		}
		if IsNotFound(err) {
			return nil, nil
		}
		return nil, err
	}
	defer resp.Body.Close()
	var records []struct{ Deleted string }
	if err := json.NewDecoder(resp.Body).Decode(&records); err != nil {
		return nil, err
	}
	var ids []string
	for _, r := range records {
		if r.Deleted != "" {
			ids = append(ids, r.Deleted)
		}
	}
	return ids, nil
}

// removeUnusedSteps removes the image id and those under it, up to the first one that has a name, that another image is
// built on or that a container uses.
func (a *Admin) removeUnusedSteps(ctx context.Context, id string) error {
	var all []struct {
		Image
		ParentID string `json:"ParentId"`
	}
	if err := a.getJSON(ctx, "/images/json", url.Values{"all": {"1"}}, &all); err != nil {
		return err
	}
	parent := make(map[string]string, len(all)) // of the images without a name
	children := make(map[string]int, len(all))
	for _, img := range all {
		children[img.ParentID]++
		if len(img.RepoTags) == 0 && len(img.RepoDigests) == 0 {
			parent[img.ID] = img.ParentID
		}
	}
	for {
		next, unnamed := parent[id]
		if !unnamed || children[id] > 0 {
			return nil
		}
		if _, err := a.deleteImage(ctx, id); err != nil {
			if errors.Is(err, ErrImageInUse) {
				return nil
			}
			return err
		}
		children[next]--
		id = next
	}
}
