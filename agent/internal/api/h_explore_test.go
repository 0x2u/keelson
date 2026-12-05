package api

import (
	"context"
	"net/http"
	"strings"
	"testing"
)

func TestTheExplorerReadsAreSignedAndAuditedWithoutTheFiltersValue(t *testing.T) {
	r := newRig(t)
	if a := r.get("/v2/services/shop%2Fdb%40production/explore"); a.status != http.StatusOK || !strings.Contains(string(a.body), `"customers"`) {
		t.Fatalf("overview: %d %s", a.status, a.body)
	}
	rows := "/v2/services/shop%2Fdb%40production/explore/rows"
	// Reading data needs the deploy secret: the read token alone is refused.
	if a := r.send("POST", rows, []byte(`{"table":"customers"}`), nil); a.status == http.StatusOK {
		t.Fatalf("an unsigned read of rows was answered: %d", a.status)
	}
	a := r.sign("POST", rows, map[string]any{"table": "customers", "reveal": true, "filter": map[string]any{"column": "email", "op": "contains", "value": "jane.doe@example.com"}})
	if a.status != http.StatusOK || !strings.Contains(string(a.body), "a@x.fr") {
		t.Fatalf("rows: %d %s", a.status, a.body)
	}
	entries, err := r.st.Audit(context.Background(), 5, 0)
	if err != nil || len(entries) == 0 {
		t.Fatalf("audit: %v %v", entries, err)
	}
	e := entries[0]
	if e.Action != "database.read" || !strings.Contains(e.Detail, "public.customers where email contains, hidden columns revealed") || strings.Contains(e.Detail, "jane.doe") {
		t.Fatalf("audit entry: %+v", e)
	}
	if a := r.sign("POST", rows, map[string]any{"table": "nope"}); a.status != http.StatusNotFound {
		t.Fatalf("unknown table: %d %s", a.status, a.body)
	}
	if a := r.sign("POST", rows, map[string]any{"table": "customers", "limit": 500}); a.status != http.StatusBadRequest {
		t.Fatalf("a refused request: %d %s", a.status, a.body)
	}
}
