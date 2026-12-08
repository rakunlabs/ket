package mcpserver

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"github.com/rakunlabs/ket/internal/catalog"
)

// The names a change refers to, also in batches and lists of parameters
// or nets, so a claim on them is respected.
func TestTouchedObjects(t *testing.T) {
	got := touchedObjects(json.RawMessage(`{"name":"lid","project":"case","steps":[
		{"cmd":"boolean","args":{"target":"body","tools":["usb_cut","led"]}},
		{"cmd":"set_parameters","args":{"parameters":[{"name":"wall","expr":2}]}},
		{"cmd":"connect","args":{"nets":[{"name":"GND","pins":["U1.1"]}]}}]}`))
	for _, want := range []string{"lid", "body", "usb_cut", "led", "wall", "GND"} {
		if !slices.Contains(got, want) {
			t.Errorf("%q missing from %v", want, got)
		}
	}
	if slices.Contains(got, "case") || slices.Contains(got, "U1.1") {
		t.Errorf("project and pins are not objects: %v", got)
	}
}

func TestCollabTools(t *testing.T) {
	cat, err := catalog.Load()
	if err != nil {
		t.Fatal(err)
	}
	if len(cat.Commands) == 0 {
		t.Skip("catalog.json is empty: run `make gen`")
	}
	tools := NewTools(cat, nil, nil)
	byName := map[string]Tool{}
	for _, tool := range tools.List(ScopeMCP) {
		byName[tool.Name] = tool
	}
	for name := range collabTools {
		if _, ok := byName[name]; !ok {
			t.Errorf("%s is not a tool", name)
		}
	}
	box := byName["box"]
	if !strings.Contains(string(box.Schema), expectProp) {
		t.Error("a change must take expect_revision")
	}
	if strings.Contains(string(byName["get_document"].Schema), expectProp) {
		t.Error("a query must not take expect_revision")
	}
	if !byName[toolActivity].ReadOnly {
		t.Error("get_activity is a query")
	}
	if !strings.Contains(string(byName[toolUndo].Schema), "force") {
		t.Error("undo takes force")
	}
}
