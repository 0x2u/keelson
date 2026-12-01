package main

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/model"
)

func TestCapabilitiesTextSaysWhatIsImplementedAndWhatIsReserved(t *testing.T) {
	var out bytes.Buffer
	if err := capabilitiesCmd(nil, &out); err != nil {
		t.Fatal(err)
	}
	text := out.String()
	for _, c := range model.Capabilities() {
		var row string
		for _, line := range strings.Split(text, "\n") {
			if f := strings.Fields(line); len(f) >= 3 && f[0] == string(c.Family) && f[1] == c.Name {
				row = line
			}
		}
		if row == "" || !strings.Contains(row, " "+string(c.State)+" ") {
			t.Errorf("%s/%s (%s) is not listed with its state: %q", c.Family, c.Name, c.State, row)
		}
	}
	for _, ct := range model.ConnectionTypes() {
		if !strings.Contains(text, ct.Name) {
			t.Errorf("connection type %s is not listed", ct.Name)
		}
	}
}

// The json form is the body of GET /v2/capabilities.
func TestCapabilitiesJSONIsWhatTheAPIServes(t *testing.T) {
	var out bytes.Buffer
	if err := capabilitiesCmd([]string{"--format", "json"}, &out); err != nil {
		t.Fatal(err)
	}
	var got apitypes.Capabilities
	if err := json.Unmarshal(out.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if len(got.Capabilities) != len(model.Capabilities()) || len(got.ConnectionTypes) != len(model.ConnectionTypes()) || len(got.Events) != len(model.KnownEvents()) {
		t.Errorf("the table is not the model's: %d %d %d", len(got.Capabilities), len(got.ConnectionTypes), len(got.Events))
	}
}

func TestCapabilitiesRefusesWhatItDoesNotKnow(t *testing.T) {
	for _, args := range [][]string{{"--format", "xml"}, {"extra"}, {"--nope"}} {
		if c := exitCode(capabilitiesCmd(args, &bytes.Buffer{})); c != 2 {
			t.Errorf("%v: exit %d, want 2", args, c)
		}
	}
}
