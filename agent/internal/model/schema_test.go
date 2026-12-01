package model

import (
	"encoding/json"
	"testing"
)

func TestSchemaShape(t *testing.T) {
	for _, file := range []string{SchemaProject, SchemaServer} {
		a, err := Schema(file, nil)
		if err != nil {
			t.Fatal(err)
		}
		b, _ := Schema(file, nil)
		if string(a) != string(b) {
			t.Errorf("%s: the schema must be the same bytes every time", file)
		}
		var doc map[string]any
		if err := json.Unmarshal(a, &doc); err != nil {
			t.Fatalf("%s: %v", file, err)
		}
		if doc["additionalProperties"] != false {
			t.Errorf("%s: unknown keys must be refused", file)
		}
	}
	b, _ := Schema(SchemaProject, nil)
	var doc struct {
		Defs map[string]struct {
			OneOf []map[string]any `json:"oneOf"`
		} `json:"$defs"`
		Properties map[string]any `json:"properties"`
	}
	if err := json.Unmarshal(b, &doc); err != nil {
		t.Fatal(err)
	}
	if n := len(doc.Defs["Service"].OneOf); n != 5 {
		t.Errorf("a service has one variant per kind, got %d", n)
	}
	if _, ok := doc.Defs["reserved"]; !ok {
		t.Errorf("reserved keys need their definition")
	}
	if _, ok := doc.Properties["owner"]; !ok {
		t.Errorf("a reserved key is in the schema (marked), not absent")
	}
}
