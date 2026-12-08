package hub

import (
	"context"
	"testing"
	"time"

	"github.com/rakunlabs/ket/internal/config"
	"github.com/rakunlabs/ket/internal/store"
)

// Presence lists the people with the project open and the agents working
// on it; names are unique, notes queue for the agents they are for.
func TestPresence(t *testing.T) {
	ctx := context.Background()
	h := New(nil, config.Hub{})
	pr := &project{id: "p1", branch: "main", main: true}
	conn := &fakeConn{}
	ana := &Session{ID: "s1", project: pr, hub: h, conn: conn, User: "user:ana", joined: time.Now(), selected: "lid", view: "3d"}
	ana2 := &Session{ID: "s2", project: pr, hub: h, conn: &fakeConn{}, User: "user:ana", joined: time.Now(), selected: "wall"}
	pr.sessions = []*Session{ana, ana2}
	h.projects[key("p1", "main")] = pr

	a := h.TouchAgent(ctx, "p1", AgentInfo{Author: "mcp:abcdef@ana", Client: "Claude Code", User: "user:ana"}, "box")
	if a.Name != "claude-code-cdef" || a.User != "user:ana" || a.Command != "box" {
		t.Fatalf("agent = %+v", a)
	}
	if !h.pendingPresence["p1"] {
		t.Fatal("a new agent must be announced")
	}
	h.TouchAgent(ctx, "p1", AgentInfo{Author: "ai:conv1234"}, "")
	if _, err := h.SetAgentStatus(ctx, "p1", AgentInfo{Author: "ai:conv1234"}, ptr("Claude-Code-cdef"), nil, nil); err == nil {
		t.Fatal("a name another agent uses must be refused")
	}
	if m, err := h.SetAgentStatus(ctx, "p1", AgentInfo{Author: "ai:conv1234"}, ptr("pcb"), ptr("routing"), []string{"GND"}); err != nil || m.Status != "routing" || m.Objects[0] != "GND" {
		t.Fatalf("status: %+v %v", m, err)
	}

	list := h.Presence("p1")
	if len(list) != 3 || list[0].Kind != "person" || list[0].Tabs != 2 || len(list[0].Objects) != 2 {
		t.Fatalf("presence = %+v", list)
	}

	h.NoteAdded("p1", &store.Note{ID: "n1", Author: "user:ana", Text: "hi pcb", To: "pcb"})
	h.NoteAdded("p1", &store.Note{ID: "n2", Author: "ai:conv1234", Text: "mine"})
	if u := h.TakeUnread("p1", "ai:conv1234"); len(u) != 1 {
		t.Fatalf("pcb's unread = %v (not its own note)", u)
	}
	if u := h.TakeUnread("p1", "mcp:abcdef@ana"); len(u) != 1 {
		t.Fatalf("the other agent gets the note to everyone only: %v", u)
	}
	if u := h.TakeUnread("p1", "ai:conv1234"); len(u) != 0 {
		t.Fatal("unread notes are taken once")
	}

	if h.SeenHead("p1", "ai:conv1234", "main", 3) != -1 || h.SeenHead("p1", "ai:conv1234", "main", 5) != 3 {
		t.Fatal("SeenHead must return the head before")
	}

	old := AgentIdle
	AgentIdle = 0
	defer func() { AgentIdle = old }()
	if list := h.Presence("p1"); len(list) != 1 {
		t.Fatalf("idle agents must drop out: %+v", list)
	}
}

// An agent's commands run in its own person's tab, not in a colleague's.
func TestExecutorPrefersTheAgentsUser(t *testing.T) {
	h := New(nil, config.Hub{})
	p := &store.Project{ID: "p1", MainBranch: "main"}
	pr := &project{id: "p1", branch: "main", main: true}
	ana := &Session{ID: "s1", project: pr, hub: h, conn: &fakeConn{}, User: "user:ana"}
	bob := &Session{ID: "s2", project: pr, hub: h, conn: &fakeConn{}, User: "user:bob"}
	pr.sessions = []*Session{ana, bob}
	h.projects[key("p1", "main")] = pr

	if s := h.executor(p, "", "user:ana"); s != ana {
		t.Fatalf("executor = %v, want ana's tab", s.ID)
	}
	if s := h.executor(p, ""); s != bob {
		t.Fatal("without a user, the newest tab runs it")
	}
	if s := h.executor(p, "", "user:carol"); s != bob {
		t.Fatal("a user without a tab falls back to the newest one")
	}
	if !h.BranchOpen(p, "") || h.BranchOpen(p, "b1") {
		t.Fatal("BranchOpen")
	}
	owns := OwnedBy("user:ana")
	if !owns("mcp:x@ana") || !owns("ai:c1@ana") || owns("mcp:x@anabel") || owns("user:bob") {
		t.Fatal("OwnedBy must match ana's agents only")
	}
	if !OwnedBy("user")("user:bob") {
		t.Fatal("without accounts every change is the user's")
	}

	// A proposal tab never runs the design's commands.
	prop := &project{id: "p1", branch: "b1"}
	carl := &Session{ID: "s3", project: prop, hub: h, conn: &fakeConn{}, User: "user:ana"}
	prop.sessions = []*Session{carl}
	h.projects[key("p1", "b1")] = prop
	if s := h.executor(p, "", "user:ana"); s != ana {
		t.Fatal("main's calls must run on main")
	}
	if s := h.executor(p, "b1"); s != carl {
		t.Fatal("a proposal's calls run in its tab")
	}
	h.mu.Lock()
	delete(h.projects, key("p1", "main"))
	h.mu.Unlock()
	if s := h.executor(p, ""); s != nil {
		t.Fatal("with only a proposal tab open, main has no executor")
	}
}

// A tab tells the hub what it has selected and which view it shows.
func TestPresenceFrame(t *testing.T) {
	h := New(nil, config.Hub{})
	pr := &project{id: "p1", branch: "main"}
	conn := &fakeConn{}
	s := &Session{ID: "s1", project: pr, hub: h, conn: conn, User: "user:ana"}
	pr.sessions = []*Session{s}
	if err := s.Handle(context.Background(), []byte(`{"t":"presence","selected":"lid","view":"pcb"}`)); err != nil {
		t.Fatal(err)
	}
	if s.selected != "lid" || s.view != "pcb" {
		t.Fatalf("presence frame: %q %q", s.selected, s.view)
	}
}

func ptr(s string) *string { return &s }

// Presence changes that come close together share one broadcast.
func TestPresenceDebounced(t *testing.T) {
	old := PresenceDelay
	PresenceDelay = 50 * time.Millisecond
	defer func() { PresenceDelay = old }()

	h := New(nil, config.Hub{})
	pr := &project{id: "p1", branch: "main", main: true}
	conn := &fakeConn{}
	s := &Session{ID: "s1", project: pr, hub: h, conn: conn, User: "user:ana"}
	pr.sessions = []*Session{s}
	h.projects[key("p1", "main")] = pr

	for _, sel := range []string{"a", "b", "c", "d"} {
		_ = s.Handle(context.Background(), []byte(`{"t":"presence","selected":"`+sel+`","view":"3d"}`))
	}
	time.Sleep(200 * time.Millisecond)
	conn.mu.Lock()
	n := 0
	var last map[string]any
	for _, f := range conn.frames {
		if f["t"] == "presence" {
			n++
			last = f
		}
	}
	conn.mu.Unlock()
	if n != 1 {
		t.Fatalf("%d presence frames for 4 quick selections, want 1", n)
	}
	people := last["people"].([]any)
	if objs := people[0].(map[string]any)["objects"].([]any); len(objs) != 1 || objs[0] != "d" {
		t.Fatalf("the broadcast must carry the latest selection: %v", objs)
	}
}

// A change on main tells the project's proposal tabs, not main's own.
func TestMainMovedReachesProposalTabs(t *testing.T) {
	h := New(nil, config.Hub{})
	main := &project{id: "p1", branch: "main", main: true}
	prop := &project{id: "p1", branch: "b1"}
	other := &project{id: "p2", branch: "b2"}
	mc, pc, oc := &fakeConn{}, &fakeConn{}, &fakeConn{}
	main.sessions = []*Session{{ID: "s1", project: main, hub: h, conn: mc}}
	prop.sessions = []*Session{{ID: "s2", project: prop, hub: h, conn: pc}}
	other.sessions = []*Session{{ID: "s3", project: other, hub: h, conn: oc}}
	h.projects[key("p1", "main")] = main
	h.projects[key("p1", "b1")] = prop
	h.projects[key("p2", "b2")] = other

	h.mainMoved(context.Background(), main, 7)
	if f := pc.last(); f["t"] != "main" || f["head"] != float64(7) {
		t.Fatalf("proposal tab got %v", f)
	}
	if len(mc.frames) != 0 || len(oc.frames) != 0 {
		t.Fatal("only the project's proposal tabs are told")
	}
	h.mainMoved(context.Background(), prop, 9)
	if len(pc.frames) != 1 {
		t.Fatal("a proposal's own changes are not news to it")
	}
}
