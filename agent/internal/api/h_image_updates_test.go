package api

import (
	"strings"
	"testing"

	"github.com/0x2u/keelson/agent/internal/apitypes"
)

func TestImagesInUseAreListedWithTheirUpdates(t *testing.T) {
	r := newRig(t)
	var list apitypes.ImageUpdates
	r.get("/v2/system/image-updates").decode(t, &list)
	if !list.Enabled || list.EverySeconds != 86400 || len(list.Items) != 3 {
		t.Fatalf("%+v", list)
	}
	if im := list.Items[0]; im.Newer != "v3" || !im.Rebuilt || im.CheckedAt == nil || im.Untracked != "" || im.UsedBy[0].Service != "web" {
		t.Errorf("%+v", im)
	}
	if a, b := list.Items[1].Untracked, list.Items[2].Untracked; a != apitypes.ImagePinned || b != apitypes.ImageUnlisted {
		t.Errorf("%q %q", a, b)
	}
	text := string(r.get("/v2/metrics").body)
	if !strings.Contains(text, `keelson_image_outdated{image="web:v2",image_id="aaaaaaaaaaaa"} 1`) || strings.Count(text, "\nkeelson_image_outdated{") != 1 {
		t.Error("an image that is not followed has no series, one that is has")
	}
}
