package mcpserver

import (
	"context"
	"encoding/json"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/rakunlabs/ket/internal/catalog"
	"github.com/rakunlabs/ket/internal/config"
	"github.com/rakunlabs/ket/internal/hub"
	"github.com/rakunlabs/ket/internal/store"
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

// An agent's call on its proposal whose tab is asleep (or was closed)
// wakes it in the user's window and runs there; claims are cached and
// refreshed when they change.
func TestProposalTabWakes(t *testing.T) {
	dsn := os.Getenv("KET_TEST_DSN")
	if dsn == "" {
		t.Skip("KET_TEST_DSN not set")
	}
	ctx := context.Background()
	st, err := store.New(ctx, config.Store{Postgres: config.Postgres{DSN: dsn, MaxOpenConns: 4, Migrate: true}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(st.Close)
	cat, err := catalog.Load()
	if err != nil || len(cat.Commands) == 0 {
		t.Skip("catalog.json is empty: run `make gen`")
	}
	p, _ := st.CreateProject(ctx, "wake test", "", "")
	t.Cleanup(func() { _ = st.DeleteProject(ctx, p.ID) })
	b, _ := st.CreateBranch(ctx, p.MainBranch, "agent work")

	h := hub.New(st, config.Hub{CallTimeout: 5 * time.Second})
	tools := NewTools(cat, h, st)
	call := Call{Author: "mcp:s1", BranchID: b.ID}

	// The window opens the tab it is asked for: the proposal's.
	win := &windowConn{h: h, st: st}
	if _, err := h.Connect(ctx, win, ""); err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	res := tools.Call(ctx, "get_document", json.RawMessage(`{"project":"`+p.ID+`"}`), call)
	if time.Since(start) > 3*time.Second {
		t.Fatalf("waking the proposal tab took %s; it must not wait for a tab that is not coming", time.Since(start))
	}
	if res.IsError {
		t.Fatalf("call on a proposal without a tab: %s", res.Text)
	}
	if win.opened != "branch:"+b.ID {
		t.Fatalf("the window was asked to open %q, want the proposal", win.opened)
	}

	// Claims: cached, and a change shows at once.
	if got := h.Claims(ctx, p.ID); len(got) != 0 {
		t.Fatal(got)
	}
	if _, err := st.ClaimObjects(ctx, p.ID, "mcp:s2", "", "", []string{"lid"}, time.Minute); err != nil {
		t.Fatal(err)
	}
	if got := h.Claims(ctx, p.ID); len(got) != 0 {
		t.Fatal("claims come from the cache until they change")
	}
	h.ClaimsChanged(ctx, p.ID)
	if got := h.Claims(ctx, p.ID); len(got) != 1 {
		t.Fatalf("after ClaimsChanged: %v", got)
	}
}

// windowConn is a Ket window that opens the tabs it is asked for: a tab
// that answers every call with an empty result.
type windowConn struct {
	h      *hub.Hub
	st     *store.Store
	opened string
}

func (w *windowConn) Send(ctx context.Context, msg []byte) error {
	var f struct {
		T       string `json:"t"`
		Project string `json:"project"`
		Branch  string `json:"branch"`
	}
	_ = json.Unmarshal(msg, &f)
	if f.T != "open" {
		return nil
	}
	w.opened = "main"
	if f.Branch != "" {
		w.opened = "branch:" + f.Branch
	}
	p, err := w.st.GetProject(ctx, f.Project)
	if err != nil {
		return err
	}
	tab := &tabConn{}
	go func() {
		s, err := w.h.Join(context.Background(), p, f.Branch, tab, false, "user")
		if err != nil {
			return
		}
		tab.set(s)
	}()

	return nil
}

type tabConn struct {
	mu      sync.Mutex
	session *hub.Session
}

func (c *tabConn) set(s *hub.Session) {
	c.mu.Lock()
	c.session = s
	c.mu.Unlock()
}

func (c *tabConn) get() *hub.Session {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.session
}

func (c *tabConn) Send(_ context.Context, msg []byte) error {
	var f struct {
		T  string `json:"t"`
		ID string `json:"id"`
	}
	_ = json.Unmarshal(msg, &f)
	if f.T == "call" {
		go func() {
			for c.get() == nil {
				time.Sleep(5 * time.Millisecond)
			}
			_ = c.get().Handle(context.Background(), []byte(`{"t":"result","id":"`+f.ID+`","ok":true,"result":{"ok":true}}`))
		}()
	}

	return nil
}
