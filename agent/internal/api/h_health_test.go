package api

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/0x2u/keelson/agent/internal/apitypes"
)

func TestSystemHealthAnswersWhatItCanSeeAndNeverClaimsWhatItCannot(t *testing.T) {
	r := newRig(t)
	a := r.get("/v2/system/health")
	if a.status != http.StatusOK {
		t.Fatalf("status %d: %s", a.status, a.body)
	}
	var got apitypes.HostHealth
	if err := json.Unmarshal(a.body, &got); err != nil {
		t.Fatal(err)
	}
	if got.CheckedAt.IsZero() || len(got.Checks) < 6 {
		t.Fatalf("a time and the checks: %s", a.body)
	}
	for _, c := range got.Checks {
		if c.ID == "firewall" && c.Status != apitypes.HostCheckUnknown {
			t.Errorf("a machine with no ufw is unknown, not %q", c.Status)
		}
	}
}
