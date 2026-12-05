package explore

import (
	"errors"
	"strings"
	"testing"

	"github.com/0x2u/keelson/agent/internal/apitypes"
)

func TestSensitiveColumnsAreFoundByTheirWordsNotByAnySubstring(t *testing.T) {
	for _, name := range []string{"password", "password_hash", "passwordHash", "api_key", "resetToken", "client_secret", "totp_seed", "IBAN", "card_number", "salt", "pin"} {
		if !Sensitive(name) {
			t.Errorf("%s must be hidden", name)
		}
	}
	for _, name := range []string{"email", "monkey", "cardinality", "keyword", "pinned_at", "passenger", "hashtag_count", "id"} {
		if Sensitive(name) {
			t.Errorf("%s is not a secret", name)
		}
	}
}

func TestNormalizeFillsTheDefaultsAndRefusesWhatIsOutOfBounds(t *testing.T) {
	q := apitypes.ExploreRowsRequest{Table: "orders"}
	if err := Normalize(&q); err != nil || q.Limit != DefaultLimit {
		t.Fatalf("defaults: %+v %v", q, err)
	}
	for _, bad := range []apitypes.ExploreRowsRequest{
		{},
		{Table: "t", Limit: MaxLimit + 1},
		{Table: "t", Offset: -1},
		{Table: "t", Offset: MaxOffset + 1},
		{Table: strings.Repeat("t", MaxNameBytes+1)},
		{Table: "t\x00"},
		{Table: "t", Filter: &apitypes.ExploreFilter{Column: "a", Op: "like", Value: "x"}},
		{Table: "t", Filter: &apitypes.ExploreFilter{Op: apitypes.FilterEquals, Value: "x"}},
		{Table: "t", Filter: &apitypes.ExploreFilter{Column: "a", Op: apitypes.FilterEquals, Value: strings.Repeat("x", MaxFilterBytes+1)}},
	} {
		var req *RequestError
		if err := Normalize(&bad); !errors.As(err, &req) {
			t.Errorf("%+v: %v, want a refusal", bad, err)
		}
	}
}

func TestCheckRefusesAFilterOnAHiddenBinaryOrMissingColumn(t *testing.T) {
	cols := []apitypes.ExploreColumn{{Name: "email"}, {Name: "password_hash", Sensitive: true}, {Name: "avatar", Binary: true}}
	filter := func(col string, reveal bool) apitypes.ExploreRowsRequest {
		return apitypes.ExploreRowsRequest{Table: "users", Reveal: reveal, Filter: &apitypes.ExploreFilter{Column: col, Op: apitypes.FilterEquals, Value: "x"}}
	}
	if _, err := Check(filter("email", false), cols); err != nil {
		t.Fatal(err)
	}
	// An equality on a hidden hash would tell whether a guess is right.
	if _, err := Check(filter("password_hash", false), cols); err == nil {
		t.Error("a hidden column was filtered on")
	}
	if _, err := Check(filter("password_hash", true), cols); err != nil {
		t.Errorf("a revealed column: %v", err)
	}
	for _, col := range []string{"avatar", "nope"} {
		if _, err := Check(filter(col, true), cols); err == nil {
			t.Errorf("%s was accepted", col)
		}
	}
}

func TestCellsAreCutBetweenCharactersAndKeepTheirSize(t *testing.T) {
	long := strings.Repeat("é", CellBytes) // two bytes each
	c := Cut(long)
	if !c.Truncated || *c.SizeBytes != int64(2*CellBytes) || len(*c.Value) > CellBytes || !strings.HasPrefix(long, *c.Value) {
		t.Fatalf("cut: truncated=%v size=%v len=%d", c.Truncated, c.SizeBytes, len(*c.Value))
	}
	if c := TextCell("abc", 10_000); !c.Truncated || *c.SizeBytes != 10_000 {
		t.Fatalf("a head shorter than the value is a cut value: %+v", c)
	}
	if c := TextCell("abc", 3); c.Truncated || c.SizeBytes != nil {
		t.Fatalf("a whole value: %+v", c)
	}
}

func TestLikePatternsMatchTheValueAsWritten(t *testing.T) {
	if got := LikePattern(`50%_off\`); got != `%50\%\_off\\%` {
		t.Fatalf("pattern = %s", got)
	}
}

func TestTypedValuesAreRefusedWhenTheyCannotBeOfTheColumnsType(t *testing.T) {
	for _, c := range []struct {
		base, value string
		typed, ok   bool
	}{
		{"int4", "42", true, true}, {"int8", "-7", true, true}, {"int4", "4 OR 1=1", false, false},
		{"numeric", "1.50", true, true}, {"uuid", "0b6f1c1e-5a3c-4d0e-9f8a-1b2c3d4e5f60", true, true}, {"uuid", "nope", false, false},
		{"bool", "true", true, true}, {"text", "anything at all", false, true},
	} {
		typed, err := TypedValue(c.base, c.value)
		if typed != c.typed || (err == nil) != c.ok {
			t.Errorf("%s %q: typed=%v err=%v", c.base, c.value, typed, err)
		}
	}
}

func TestARefusalCrossesTheContainerAndComesBackTheSame(t *testing.T) {
	for _, err := range []error{ErrUnknownTable, &RequestError{Msg: "limit is 1 to 200"}} {
		r, ok := RefusalOf(err)
		if !ok || r.Err().Error() != err.Error() || errors.Is(r.Err(), ErrUnknownTable) != errors.Is(err, ErrUnknownTable) {
			t.Errorf("%v came back as %v", err, r.Err())
		}
	}
	if _, ok := RefusalOf(errors.New("disk I/O error")); ok {
		t.Error("a failure is not a refusal")
	}
}
