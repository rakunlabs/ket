package mcpserver

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/rakunlabs/ket/internal/catalog"
	"github.com/rakunlabs/ket/internal/parts"
	"github.com/rakunlabs/ket/internal/store"
)

func TestToolsFromCatalog(t *testing.T) {
	cat, err := catalog.Load()
	if err != nil {
		t.Fatal(err)
	}
	if len(cat.Commands) == 0 {
		t.Skip("catalog.json is empty: run `make gen`")
	}

	tools := NewTools(cat, nil, nil)

	mcp := tools.List(ScopeMCP)
	agent := tools.List(ScopeAgent)
	if len(mcp) != len(agent)+8 {
		t.Fatalf("MCP has %d tools, agent %d: MCP should add list_projects, create_project, open_project, close_project, list_templates, reload_ui, start_proposal and finish_proposal", len(mcp), len(agent))
	}

	for _, tool := range mcp {
		var s map[string]any
		if err := json.Unmarshal(tool.Schema, &s); err != nil {
			t.Fatalf("%s: schema is not JSON: %v", tool.Name, err)
		}
		if s["type"] != "object" {
			t.Errorf("%s: schema type = %v, want object", tool.Name, s["type"])
		}
		if tool.Name == toolListProjects || tool.Name == toolCreateProject || tool.Name == toolFinish || tool.Name == toolOpenProject || tool.Name == toolCloseProject || tool.Name == toolReload || tool.Name == toolListTemplates {
			continue
		}
		props, _ := s["properties"].(map[string]any)
		if _, ok := props[projectProp]; !ok {
			t.Errorf("%s: MCP schema lacks the project argument", tool.Name)
		}
	}

	for _, tool := range agent {
		var s map[string]any
		_ = json.Unmarshal(tool.Schema, &s)
		props, _ := s["properties"].(map[string]any)
		if _, ok := props[projectProp]; ok {
			t.Errorf("%s: agent schema must not have the project argument", tool.Name)
		}
	}
}

func TestToResultLiftsImages(t *testing.T) {
	res := toResult(json.RawMessage(`{"text":"two views","images":[{"mime":"image/png","data":"aGVsbG8="}]}`))
	if res.Text != "two views" {
		t.Errorf("text = %q", res.Text)
	}
	if len(res.Images) != 1 || string(res.Images[0].Data) != "hello" {
		t.Errorf("images = %+v", res.Images)
	}
}

func TestUploadLink(t *testing.T) {
	tickets := parts.NewTickets()
	tools := NewTools(&catalog.Catalog{}, nil, nil)
	tools.SetUploads(tickets, func(context.Context) string { return "https://ket.example" })
	p := &store.Project{ID: "p1"}

	if _, err := tools.uploadAsset(t.Context(), p, json.RawMessage(`{"name":"notes.txt"}`)); err == nil {
		t.Fatal("want refusal of a .txt")
	}
	res, err := tools.uploadAsset(t.Context(), p, json.RawMessage(`{"name":"set.3mf"}`))
	if err != nil {
		t.Fatal(err)
	}
	var out struct {
		URL  string `json:"upload_url"`
		Curl string `json:"curl"`
	}
	if err := json.Unmarshal([]byte(res.Text), &out); err != nil {
		t.Fatalf("%v: %s", err, res.Text)
	}
	token, ok := strings.CutPrefix(out.URL, "https://ket.example/api/v1/uploads/")
	if !ok || len(token) < 32 || !strings.Contains(out.Curl, "-T") {
		t.Fatalf("link: %+v", out)
	}
	tk, ok := tickets.Take(token)
	if !ok || tk.ProjectID != "p1" || tk.Name != "set.3mf" {
		t.Fatalf("ticket: %+v %v", tk, ok)
	}
	if _, ok := tickets.Take(token); ok {
		t.Fatal("a link works once")
	}
}

func TestCurrentProjectExpires(t *testing.T) {
	tools := NewTools(nil, nil, nil)
	tools.setCurrent("mcp:a", "p1")
	if got := tools.currentOf("mcp:a"); got != "p1" {
		t.Fatalf("current = %q, want p1", got)
	}
	if got := tools.currentOf("mcp:b"); got != "" {
		t.Fatalf("another session has no project, got %q", got)
	}
	tools.mu.Lock()
	tools.current["mcp:a"] = current{project: "p1", used: time.Now().Add(-proposalTTL - time.Minute)}
	tools.mu.Unlock()
	if got := tools.currentOf("mcp:a"); got != "" {
		t.Fatalf("an idle session's project must expire, got %q", got)
	}
	tools.setCurrent("mcp:a", "p2")
	tools.setCurrent("mcp:a", "")
	if got := tools.currentOf("mcp:a"); got != "" {
		t.Fatalf("forgotten project still set: %q", got)
	}
}

func TestProposalsExpire(t *testing.T) {
	tools := NewTools(nil, nil, nil)
	tools.startProposal("mcp:a", "b1")
	if got := tools.proposalOf("mcp:a"); got != "b1" {
		t.Fatalf("proposal = %q, want b1", got)
	}
	tools.mu.Lock()
	tools.proposals["mcp:a"] = proposal{branch: "b1", used: time.Now().Add(-proposalTTL - time.Minute)}
	tools.proposals["mcp:old"] = proposal{branch: "b0", used: time.Now().Add(-proposalTTL - time.Minute)}
	tools.mu.Unlock()
	if got := tools.proposalOf("mcp:a"); got != "" {
		t.Fatalf("an idle session's proposal must expire, got %q", got)
	}
	tools.startProposal("mcp:b", "b2")
	tools.mu.Lock()
	_, stale := tools.proposals["mcp:old"]
	tools.mu.Unlock()
	if stale {
		t.Fatal("starting a proposal must drop expired ones")
	}
	tools.endProposal("mcp:b")
	if tools.proposalOf("mcp:b") != "" {
		t.Fatal("finished proposal still set")
	}
}

func TestCurrentProjectNeedsOwnSession(t *testing.T) {
	tools := NewTools(nil, nil, nil)
	tools.setCurrent("mcp", "p1")
	if got := tools.currentOf("mcp"); got != "" {
		t.Fatalf("calls without an MCP session share one author and must not share a project, got %q", got)
	}
}
