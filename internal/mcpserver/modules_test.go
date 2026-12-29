package mcpserver

import (
	"encoding/json"
	"strings"
	"testing"
)

// Subagents on one connection are agents of their own, and stay their person's.
func TestCallAs(t *testing.T) {
	a, err := Call{Author: "mcp:s1@ana", User: "user:ana"}.as(json.RawMessage(`"motor-builder"`))
	if err != nil || a.Author != "mcp:s1/motor-builder@ana" || a.Session != "mcp:s1@ana" {
		t.Fatalf("%+v, %v", a, err)
	}
	if b, _ := a.as(json.RawMessage(`"other"`)); b.Author != a.Author {
		t.Fatal("run_command must not name the agent twice")
	}
	if b, _ := (Call{Author: "mcp:s1"}).as(json.RawMessage(`"x"`)); b.Author != "mcp:s1/x" {
		t.Fatal(b.Author)
	}
	if b, err := (Call{Author: "mcp:s1"}).as(json.RawMessage(`""`)); err != nil || b.Author != "mcp:s1" {
		t.Fatal("no name is the session itself")
	}
	for _, bad := range []string{`"a@bob"`, `"a/b"`, `"a b"`, `3`} {
		if _, err := (Call{Author: "mcp:s1"}).as(json.RawMessage(bad)); err == nil {
			t.Errorf("agent %s must be refused", bad)
		}
	}
	if !sameUser("mcp:s1/x@ana", "mcp:s2/x@ana") || sameUser("mcp:s1/x@ana", "mcp:s1/x@bob") {
		t.Error("sameUser")
	}
}

func TestClaimCovers(t *testing.T) {
	for _, c := range []struct {
		object, name string
		want         bool
	}{
		{"motor_*", "motor", true}, {"motor_*", "motor_shaft", true}, {"motor_*", "motors", false},
		{"motor", "motor_shaft", false}, {"lid", "lid", true},
	} {
		if got := claimCovers(c.object, c.name); got != c.want {
			t.Errorf("claimCovers(%q, %q) = %v", c.object, c.name, got)
		}
	}
}

func TestAgentArgument(t *testing.T) {
	if s := string(withAgent(json.RawMessage(`{"type":"object","properties":{"name":{"type":"string"}}}`))); !strings.Contains(s, `"agent"`) || !strings.Contains(s, `"name"`) {
		t.Error(s)
	}
}
