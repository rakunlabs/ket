package hub

import (
	"context"
	"encoding/json"
	"sync/atomic"
	"testing"
	"time"

	"github.com/rakunlabs/ket/internal/config"
	"github.com/rakunlabs/ket/internal/store"
)

// A call on a new proposal branch waits for the browser to follow it: the
// tab leaves main and joins the branch a moment after start_proposal.
func TestCallWaitsForProposalBranch(t *testing.T) {
	h := New(nil, config.Hub{CallTimeout: 5 * time.Second})
	p := &store.Project{ID: "p1", MainBranch: "main"}

	conn := &fakeConn{}
	go func() {
		time.Sleep(200 * time.Millisecond)
		h.mu.Lock()
		pr := &project{id: p.ID, branch: "b1"}
		pr.sessions = append(pr.sessions, &Session{ID: "s1", project: pr, hub: h, conn: conn})
		h.projects[key(p.ID, "b1")] = pr
		h.mu.Unlock()
	}()

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	done := make(chan error, 1)
	go func() {
		_, err := h.Call(ctx, p, "b1", "box", nil, "mcp", CallOptions{Wait: true})
		done <- err
	}()

	// The call reaches the session once it has joined; answer it.
	deadline := time.Now().Add(2 * time.Second)
	for {
		conn.mu.Lock()
		n := len(conn.frames)
		conn.mu.Unlock()
		if n > 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the call never reached the session that joined the branch")
		}
		time.Sleep(20 * time.Millisecond)
	}
	f := conn.last()
	if f["t"] != "call" || f["cmd"] != "box" {
		t.Fatalf("frame = %v, want the box call", f)
	}
	h.mu.Lock()
	s := h.projects[key(p.ID, "b1")].sessions[0]
	h.mu.Unlock()
	if err := s.Handle(ctx, []byte(`{"t":"result","id":"`+f["id"].(string)+`","ok":true,"result":{}}`)); err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != nil {
		t.Fatalf("call: %v", err)
	}
}

// A session that has not been greeted yet takes no calls: the browser
// refuses commands that arrive before hello.
func TestJoiningSessionTakesNoCalls(t *testing.T) {
	h := New(nil, config.Hub{CallTimeout: time.Second})
	p := &store.Project{ID: "p1", MainBranch: "main"}
	pr := &project{id: p.ID, branch: "main", main: true}
	s := &Session{ID: "s1", project: pr, hub: h, conn: &fakeConn{}}
	s.joining.Store(true)
	pr.sessions = []*Session{s}
	h.projects[key(p.ID, "main")] = pr

	if h.executor(p, "") != nil || h.BranchOpen(p, "") {
		t.Fatal("a joining session must not be offered for calls")
	}
	s.joining.Store(false)
	if h.executor(p, "") != s || !h.BranchOpen(p, "") {
		t.Fatal("a joined session must take calls")
	}
}

func TestCallOnProposalWithoutBrowser(t *testing.T) {
	old := BranchFollowTimeout
	BranchFollowTimeout = 100 * time.Millisecond
	defer func() { BranchFollowTimeout = old }()

	h := New(nil, config.Hub{CallTimeout: time.Second})
	p := &store.Project{ID: "p1", MainBranch: "main"}
	if _, err := h.Call(context.Background(), p, "b1", "box", nil, "mcp", CallOptions{Wait: true}); err == nil {
		t.Fatal("a call on a branch nobody has open must fail")
	}
}

func TestCallBudget(t *testing.T) {
	base := 60 * time.Second
	for _, c := range []struct {
		name string
		args string
		want time.Duration
	}{
		{"no timeout", `{"nets":["A"]}`, base},
		{"own timeout", `{"timeout":120}`, 180 * time.Second},
		{"steps add up", `{"steps":[{"cmd":"autoroute","args":{"timeout":30}},{"cmd":"autoroute","args":{"timeout":25}},{"cmd":"add_via","args":{}}]}`, 115 * time.Second},
		{"capped", `{"timeout":100000}`, maxCallBudget},
		{"not an object", `[1,2]`, base},
		{"negative", `{"timeout":-5}`, base},
	} {
		if got := callBudget(base, json.RawMessage(c.args)); got != c.want {
			t.Errorf("%s: got %s, want %s", c.name, got, c.want)
		}
	}
}

// A result that arrives while the session closes must not block either
// side: the read loop and Leave both try to answer the call.
func TestLeaveRacesResult(t *testing.T) {
	h := New(nil, config.Hub{CallTimeout: 5 * time.Second})
	for range 200 {
		pr := &project{id: "p1", branch: "main"}
		s := &Session{ID: "s1", project: pr, hub: h, conn: &fakeConn{}}
		pr.sessions = []*Session{s}
		ch := make(chan callResult, 1)
		s.pending.Store("k1", ch)

		done := make(chan struct{}, 2)
		go func() {
			_ = s.Handle(context.Background(), []byte(`{"t":"result","id":"k1","ok":true}`))
			done <- struct{}{}
		}()
		go func() {
			h.Leave(s)
			done <- struct{}{}
		}()
		for range 2 {
			select {
			case <-done:
			case <-time.After(2 * time.Second):
				t.Fatal("Leave and a late result deadlocked")
			}
		}
		if len(ch) != 1 {
			t.Fatalf("the call got %d answers, want 1", len(ch))
		}
	}
}

type stuckConn struct {
	release chan struct{}
	closed  chan struct{}
}

func (c *stuckConn) Send(ctx context.Context, _ []byte) error {
	select {
	case <-c.release:
	case <-ctx.Done():
	}
	return nil
}

func (c *stuckConn) Close() { close(c.closed) }

// A browser that stops reading is dropped once its queue is full, and the
// other sessions keep getting frames.
func TestSlowSessionDoesNotBlockOthers(t *testing.T) {
	old := SendQueue
	SendQueue = 4
	defer func() { SendQueue = old }()

	h := New(nil, config.Hub{})
	pr := &project{id: "p1", branch: "main"}
	stuck := &stuckConn{release: make(chan struct{}), closed: make(chan struct{})}
	defer close(stuck.release)
	slow := &Session{ID: "slow", project: pr, hub: h, conn: stuck}
	fast := &fakeConn{}
	quick := &Session{ID: "quick", project: pr, hub: h, conn: fast}
	slow.start()
	quick.start()
	pr.sessions = []*Session{slow, quick}
	h.projects[key("p1", "main")] = pr

	done := make(chan struct{})
	go func() {
		for i := range 20 {
			h.broadcast(context.Background(), pr, nil, map[string]any{"t": "op", "seq": i})
			time.Sleep(2 * time.Millisecond)
		}
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("broadcast blocked on a stalled session")
	}
	select {
	case <-stuck.closed:
	case <-time.After(2 * time.Second):
		t.Fatal("the stalled session was not closed")
	}
	if !slow.closed.Load() {
		t.Fatal("the stalled session is still registered")
	}
	deadline := time.Now().Add(2 * time.Second)
	for {
		fast.mu.Lock()
		n := 0
		for _, f := range fast.frames {
			if f["t"] == "op" {
				n++
			}
		}
		fast.mu.Unlock()
		if n == 20 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("the quick session got %d of 20 frames", n)
		}
		time.Sleep(10 * time.Millisecond)
	}
	h.Leave(quick)
}

// A read-only tab cannot commit, and no tab can pass itself off as an agent:
// an agent author is trusted only while the hub has a call of that agent running there.
func TestViewerAndAuthor(t *testing.T) {
	h := New(nil, config.Hub{})
	pr := &project{id: "p1", branch: "main"}
	conn := &fakeConn{}
	s := &Session{ID: "s1", project: pr, hub: h, conn: conn, Viewer: true, User: "user:vic"}
	pr.sessions = []*Session{s}
	if err := s.Handle(context.Background(), []byte(`{"t":"commit","id":"c1","base":0,"op":{"cmd":"box"}}`)); err != nil {
		t.Fatal(err)
	}
	if f := conn.last(); f["t"] != "nack" || f["id"] != "c1" {
		t.Fatalf("viewer commit answered %v, want a nack", f)
	}
	for _, d := range []string{"undo", "redo"} {
		_ = s.Handle(context.Background(), []byte(`{"t":"`+d+`","id":"u1"}`))
		if f := conn.last(); f["t"] != "nack" {
			t.Fatalf("viewer %s answered %v", d, f)
		}
	}

	if got := s.authorOf("ai:mcp:x"); got != "user:vic" {
		t.Fatalf("claimed agent without a call = %q, want the signed-in user", got)
	}
	n := new(atomic.Int32)
	n.Add(1)
	s.agents.Store("ai:mcp:x", n)
	if got := s.authorOf("ai:mcp:x"); got != "ai:mcp:x" {
		t.Fatalf("agent with a running call = %q", got)
	}
	if got := (&Session{}).authorOf(""); got != "user" {
		t.Fatalf("no account = %q", got)
	}
}
