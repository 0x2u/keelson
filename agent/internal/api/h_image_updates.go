package api

import (
	"net/http"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/imagescan"
	"github.com/0x2u/keelson/agent/internal/imagewatch"
)

// systemImageUpdates is GET /v2/system/image-updates.
func (s *Server) systemImageUpdates(w http.ResponseWriter, r *http.Request) {
	if s.d.ImageUpdates == nil {
		unavailable(w, "the search for updates of images")
		return
	}
	st := s.d.ImageUpdates.State()
	out := apitypes.ImageUpdates{Enabled: st.Enabled, EverySeconds: int64(st.Every.Seconds()), Items: make([]apitypes.ImageUpdate, len(st.Images))}
	for i, im := range st.Images {
		it := apitypes.ImageUpdate{ID: im.ID, Image: im.Name, UsedBy: imageUsers(im.UsedBy), CheckedAt: timeOrNil(im.CheckedAt), Error: im.Error, Rebuilt: im.Rebuilt, Newer: im.Newer, Major: im.Major}
		switch {
		case im.Pinned:
			it.Untracked = apitypes.ImagePinned
		case im.Unlisted:
			it.Untracked = apitypes.ImageUnlisted
		}
		out.Items[i] = it
	}
	writeJSON(w, r, http.StatusOK, out)
}

func imageUsers(list []imagescan.User) []apitypes.ImageUser {
	out := make([]apitypes.ImageUser, len(list))
	for i, u := range list {
		out[i] = apitypes.ImageUser{Container: u.Container, Project: u.Ref.Project, Service: u.Ref.Service, Env: u.Ref.Env}
	}
	return out
}

// imageUpdateMetrics is one series for each image whose registry answered: nothing on a server that does not look.
func imageUpdateMetrics(e *exposition, st imagewatch.State) {
	for _, im := range st.Images {
		if im.Pinned || im.Unlisted || im.CheckedAt.IsZero() {
			continue
		}
		e.flag("keelson_image_outdated", "1 when an image in use has an update: its tag was rebuilt, or a later version of the same major has a tag.", im.Outdated(), "image", im.Name, "image_id", im.ID[:min(len(im.ID), 12)])
	}
}

var _ ImageUpdates = (*imagewatch.Watcher)(nil)
