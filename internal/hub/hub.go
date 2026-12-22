// Package hub connects browser sessions to projects. The browser owns the
// geometry kernel (OpenCascade in WASM), so every command runs there:
//
//   - A browser that edits commits the op it already applied; the hub
//     writes it to the op log and broadcasts it to the other sessions of the
//     project.
//   - MCP and the built-in agent call a command through the hub; it is sent
//     to one session of the project (the executor), which runs it, commits
//     the op if it is a mutation, and answers with the result.
//
// Wire format (JSON text frames), browser → server:
//
//	{"t":"commit","id":"c1","base":12,"op":{...},"message":"..."}
//	{"t":"undo","id":"u1","base":13} / {"t":"redo","id":"r1","base":12}
//	    base: the head the tab saw; "force":true undoes another author's change
//	{"t":"result","id":"<call id>","ok":true,"result":{...}}
//	{"t":"ping"}
//
// server → browser:
//
//	{"t":"hello","session":"s1","head":12,"top":12}
//	{"t":"ack","id":"c1","seq":13} / {"t":"nack","id":"c1","error":"...","head":13}
//	{"t":"op","seq":13,"op":{...},"author":"..."}      another session's op
//	{"t":"head","head":11,"top":13}                    after undo/redo
//	{"t":"call","id":"k1","cmd":"box","args":{...},"author":"ai:...","expect":12}
//	{"t":"activity","author":"ai:...","text":"..."}   what an agent is doing
//	{"t":"presence",...} / {"t":"note",...}           see presence.go
package hub

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/rakunlabs/ket/internal/config"
	"github.com/rakunlabs/ket/internal/store"
)

// ErrNoSession is returned when a command needs a browser and none has the
// project open.
var ErrNoSession = errors.New("the project is not open in a browser: call open_project (or ask the user to open it in Ket) so commands can run; the geometry kernel runs in the browser")

type Hub struct {
	store *store.Store
	cfg   config.Hub

	mu       sync.Mutex
	projects map[string]*project
	// clients are the open Ket windows by user id.
	clients map[string][]*Client
	// agents are the agents working on each project, by author.
	agents map[string]map[string]*agentState
	// claims caches each project's claims; pendingPresence marks projects
	// with a presence broadcast on its way.
	claims          map[string]cachedClaims
	pendingPresence map[string]bool

	nextID atomic.Uint64

	// Build identifies the UI this server serves (a hash of its index.html,
	// which names every content-hashed asset); windows that loaded another
	// build reload themselves. Empty: no check.
	Build string
	// BuildFn, when set, reads the build each time (the UI is served from disk).
	BuildFn func() string
}

// CurrentBuild is the UI build windows should run.
func (h *Hub) CurrentBuild() string {
	if h.BuildFn != nil {
		return h.BuildFn()
	}

	return h.Build
}

type project struct {
	id     string
	branch string
	// main: the branch is the project's main branch, not a proposal.
	main     bool
	sessions []*Session
	// writeMu serializes op log writes of the project so seq stays dense.
	writeMu sync.Mutex
}

func New(st *store.Store, cfg config.Hub) *Hub {
	return &Hub{store: st, cfg: cfg, projects: map[string]*project{}, clients: map[string][]*Client{}, agents: map[string]map[string]*agentState{}, claims: map[string]cachedClaims{}, pendingPresence: map[string]bool{}}
}

// Conn is the transport of one session (a websocket in production).
type Conn interface {
	Send(ctx context.Context, msg []byte) error
}

// Session is one browser tab with a project open.
type Session struct {
	ID      string
	project *project
	hub     *Hub
	conn    Conn
	// Viewer sessions never execute calls and cannot commit (read-only
	// users, embeds).
	Viewer bool
	// User is who is signed in on this tab ("user:<name>"); it is the
	// author of the changes made in the UI. "user" without accounts.
	User string

	joined time.Time
	// selected and view are what the tab shows (presence).
	selected string
	view     string

	sendMu  sync.Mutex
	pending sync.Map // call id → chan callResult
	agents  sync.Map // author → running call count (*atomic.Int32)
	closed  atomic.Bool
	// joining is set until the hello frame is queued: the session already
	// gets broadcasts, but a call sent before hello would be refused by the
	// browser as not connected.
	joining atomic.Bool

	// out queues frames for the writer goroutine, so a slow browser does
	// not hold up the others; done stops it. Nil: send writes directly.
	out  chan []byte
	done chan struct{}
}

// SendQueue is how many frames may wait for one session; a session that
// falls further behind is closed (the browser reconnects and catches up).
var SendQueue = 256

var errSessionClosed = errors.New("the browser session is closed")

// Closer is implemented by connections the hub can drop (a stalled
// websocket); the browser reconnects by itself.
type Closer interface {
	Close()
}

func (s *Session) start() {
	s.out = make(chan []byte, SendQueue)
	s.done = make(chan struct{})
	go s.writer()
}

func (s *Session) writer() {
	for {
		select {
		case <-s.done:
			return
		case b := <-s.out:
			// The connection bounds each write itself (wsConn: 30 s).
			if err := s.conn.Send(context.Background(), b); err != nil {
				slog.Debug("session send", "session", s.ID, "error", err)
				s.drop()
				return
			}
		}
	}
}

// drop closes a session whose browser stopped reading.
func (s *Session) drop() {
	s.hub.Leave(s)
	if c, ok := s.conn.(Closer); ok {
		// The close handshake may wait on the stalled peer.
		go c.Close()
	}
}

// deliver hands a result to a waiting call without ever blocking: the
// channel holds one value and only the first delivery counts.
func deliver(ch any, r callResult) {
	select {
	case ch.(chan callResult) <- r:
	default:
	}
}

type callResult struct {
	OK     bool            `json:"ok"`
	Result json.RawMessage `json:"result,omitempty"`
	Error  string          `json:"error,omitempty"`
}

func (h *Hub) id(prefix string) string {
	return fmt.Sprintf("%s%d", prefix, h.nextID.Add(1))
}

// key is the hub's index for a project's branch: sessions on different
// branches of one project do not see each other's ops.
func key(projectID, branchID string) string { return projectID + "/" + branchID }

// Join registers a session for a branch of a project (main when branchID
// is empty) and sends it the hello frame.
func (h *Hub) Join(ctx context.Context, p *store.Project, branchID string, conn Conn, viewer bool, user string) (*Session, error) {
	if branchID == "" {
		branchID = p.MainBranch
	}
	h.mu.Lock()
	k := key(p.ID, branchID)
	pr := h.projects[k]
	if pr == nil {
		pr = &project{id: p.ID, branch: branchID, main: branchID == p.MainBranch}
		h.projects[k] = pr
	}
	s := &Session{ID: h.id("s"), project: pr, hub: h, conn: conn, Viewer: viewer, User: user, joined: time.Now()}
	s.joining.Store(true)
	s.start()
	pr.sessions = append(pr.sessions, s)
	h.mu.Unlock()

	st, err := h.store.BranchState(ctx, pr.branch)
	if err != nil {
		h.Leave(s)
		return nil, err
	}

	if err := s.send(ctx, map[string]any{"t": "hello", "session": s.ID, "head": st.Head, "top": st.Top, "user": user}); err != nil {
		h.Leave(s)
		return nil, err
	}
	s.joining.Store(false)
	h.BroadcastPresence(ctx, p.ID)

	return s, nil
}

// Leave removes the session and fails its pending calls.
func (h *Hub) Leave(s *Session) {
	if !s.closed.CompareAndSwap(false, true) {
		return
	}

	h.mu.Lock()
	pr := s.project
	for i, other := range pr.sessions {
		if other == s {
			pr.sessions = append(pr.sessions[:i], pr.sessions[i+1:]...)
			break
		}
	}
	if len(pr.sessions) == 0 {
		delete(h.projects, key(pr.id, pr.branch))
	}
	h.mu.Unlock()

	if s.done != nil {
		close(s.done)
	}

	// A result may arrive at the same moment: whoever takes the entry
	// first delivers, so neither side blocks on the channel.
	s.pending.Range(func(key, _ any) bool {
		if ch, ok := s.pending.LoadAndDelete(key); ok {
			deliver(ch, callResult{Error: "the browser session closed while running the command"})
		}
		return true
	})

	h.BroadcastPresence(context.Background(), pr.id)
}

// authorOf trusts an agent author only while that agent has a call
// running on this session; anything else is the signed-in user.
func (s *Session) authorOf(claimed string) string {
	if claimed != "" && claimed != "user" {
		if _, ok := s.agents.Load(claimed); ok {
			return claimed
		}
	}
	if s.User != "" {
		return s.User
	}

	return "user"
}

func (s *Session) send(ctx context.Context, v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}

	if s.out == nil {
		s.sendMu.Lock()
		defer s.sendMu.Unlock()

		return s.conn.Send(ctx, b)
	}

	if s.closed.Load() {
		return errSessionClosed
	}
	select {
	case s.out <- b:
		return nil
	default:
		slog.Warn("session too slow, closing it", "session", s.ID, "queued", len(s.out))
		s.drop()
		return errSessionClosed
	}
}

// broadcast sends v to every session of the project except skip.
func (h *Hub) broadcast(ctx context.Context, pr *project, skip *Session, v any) {
	h.mu.Lock()
	targets := make([]*Session, 0, len(pr.sessions))
	for _, s := range pr.sessions {
		if s != skip {
			targets = append(targets, s)
		}
	}
	h.mu.Unlock()

	for _, s := range targets {
		if err := s.send(ctx, v); err != nil {
			slog.Debug("broadcast", "session", s.ID, "error", err)
		}
	}
}

// Sessions is the number of open sessions of a project, on any branch.
func (h *Hub) Sessions(projectID string) int {
	h.mu.Lock()
	defer h.mu.Unlock()

	n := 0
	for _, pr := range h.projects {
		if pr.id == projectID {
			n += len(pr.sessions)
		}
	}

	return n
}

// Branch returns the branch a session runs on.
func (s *Session) Branch() string { return s.project.branch }

type inbound struct {
	T    string `json:"t"`
	ID   string `json:"id"`
	Base int64  `json:"base"`
	// Force undoes or redoes another author's change (the user confirmed it).
	Force    bool            `json:"force"`
	Selected string          `json:"selected"`
	View     string          `json:"view"`
	Op       json.RawMessage `json:"op"`
	Message  string          `json:"message"`
	Author   string          `json:"author"`
	OK       bool            `json:"ok"`
	Result   json.RawMessage `json:"result"`
	Error    string          `json:"error"`
}

// Handle processes one frame from the session's browser.
func (s *Session) Handle(ctx context.Context, frame []byte) error {
	var in inbound
	if err := json.Unmarshal(frame, &in); err != nil {
		return fmt.Errorf("bad frame; %w", err)
	}

	switch in.T {
	case "ping":
		return s.send(ctx, map[string]any{"t": "pong"})
	case "commit":
		if s.Viewer {
			return s.send(ctx, map[string]any{"t": "nack", "id": in.ID, "error": "read-only: you may not change this project"})
		}
		// Calls from agents carry their author; the hub knows which calls
		// it sent, so a tab cannot claim to be an agent.
		author := s.authorOf(in.Author)
		seq, err := s.hub.commit(ctx, s, in.Base, in.Op, author, in.Message)
		if err != nil {
			head, _ := s.hub.store.BranchState(ctx, s.project.branch)
			return s.send(ctx, map[string]any{"t": "nack", "id": in.ID, "error": err.Error(), "head": head.Head})
		}
		return s.send(ctx, map[string]any{"t": "ack", "id": in.ID, "seq": seq})
	case "undo", "redo":
		if s.Viewer {
			return s.send(ctx, map[string]any{"t": "nack", "id": in.ID, "error": "read-only"})
		}
		delta := int64(-1)
		if in.T == "redo" {
			delta = 1
		}
		var raw struct {
			Base *int64 `json:"base"`
		}
		_ = json.Unmarshal(frame, &raw)
		opts := store.MoveOptions{Base: raw.Base}
		// A signed-in person undoes their own changes and those of their
		// agents; force (after asking) undoes anyone's. Without accounts
		// ("user") there is one person and every change is theirs.
		if s.User != "" && s.User != "user" && !in.Force {
			opts.Author = s.User
			opts.Owns = OwnedBy(s.User)
		}
		st, err := s.hub.moveHead(ctx, s.project, delta, opts)
		if err != nil {
			nack := map[string]any{"t": "nack", "id": in.ID, "error": err.Error()}
			var ny *store.NotYoursError
			if errors.As(err, &ny) {
				nack["not_yours"] = ny.Op
			}
			return s.send(ctx, nack)
		}
		return s.send(ctx, map[string]any{"t": "ack", "id": in.ID, "seq": st.Head})
	case "presence":
		s.hub.mu.Lock()
		changed := s.selected != in.Selected || s.view != in.View
		s.selected, s.view = in.Selected, in.View
		s.hub.mu.Unlock()
		if changed {
			s.hub.BroadcastPresence(ctx, s.project.id)
		}
		return nil
	case "result":
		if ch, ok := s.pending.LoadAndDelete(in.ID); ok {
			deliver(ch, callResult{OK: in.OK, Result: in.Result, Error: in.Error})
		}
		return nil
	default:
		return fmt.Errorf("unknown frame type %q", in.T)
	}
}

func (h *Hub) commit(ctx context.Context, from *Session, base int64, op json.RawMessage, author, message string) (int64, error) {
	if len(op) == 0 {
		return 0, errors.New("empty op")
	}

	pr := from.project
	pr.writeMu.Lock()
	o, err := h.store.AppendOp(ctx, pr.branch, base, op, author, message)
	pr.writeMu.Unlock()
	if err != nil {
		return 0, err
	}

	h.broadcast(ctx, pr, from, map[string]any{"t": "op", "seq": o.Seq, "op": o.Op, "author": author, "message": message})
	h.mainMoved(ctx, pr, o.Seq)

	return o.Seq, nil
}

func (h *Hub) moveHead(ctx context.Context, pr *project, delta int64, opts store.MoveOptions) (store.BranchState, error) {
	pr.writeMu.Lock()
	st, err := h.store.MoveHead(ctx, pr.branch, delta, opts)
	pr.writeMu.Unlock()
	if err != nil {
		return st, err
	}

	h.broadcast(ctx, pr, nil, map[string]any{"t": "head", "head": st.Head, "top": st.Top})
	h.mainMoved(ctx, pr, st.Head)

	return st, nil
}

// mainMoved tells the project's proposal tabs that the design changed, so
// they compare the proposal with the current design.
func (h *Hub) mainMoved(ctx context.Context, pr *project, head int64) {
	if !pr.main {
		return
	}
	h.mu.Lock()
	var targets []*project
	for _, other := range h.projects {
		if other.id == pr.id && other != pr {
			targets = append(targets, other)
		}
	}
	h.mu.Unlock()
	for _, t := range targets {
		h.broadcast(ctx, t, nil, map[string]any{"t": "main", "head": head})
	}
}

// Undo and Redo move a branch's head (main when branchID is empty) and
// tell every session on it. opts limit them to the caller's own change.
func (h *Hub) Undo(ctx context.Context, p *store.Project, branchID string, opts store.MoveOptions) (store.BranchState, error) {
	return h.moveHead(ctx, h.projectOf(p, branchID), -1, opts)
}

func (h *Hub) Redo(ctx context.Context, p *store.Project, branchID string, opts store.MoveOptions) (store.BranchState, error) {
	return h.moveHead(ctx, h.projectOf(p, branchID), 1, opts)
}

// OwnedBy tells which authors a signed-in person ("user:ana") speaks for:
// themself and the agents working for them ("mcp:<session>@ana",
// "ai:<conversation>@ana"). Without accounts ("user") every author is.
func OwnedBy(user string) func(author string) bool {
	if user == "" || user == "user" {
		return func(string) bool { return true }
	}
	name := strings.TrimPrefix(user, "user:")
	return func(author string) bool {
		return author == user || (name != "" && strings.HasSuffix(author, "@"+name))
	}
}

// projectOf returns the live branch, or a detached one when no browser has
// it open (undo/redo still work on the log).
func (h *Hub) projectOf(p *store.Project, branchID string) *project {
	if branchID == "" {
		branchID = p.MainBranch
	}
	h.mu.Lock()
	defer h.mu.Unlock()

	if pr := h.projects[key(p.ID, branchID)]; pr != nil {
		return pr
	}

	return &project{id: p.ID, branch: branchID, main: branchID == p.MainBranch}
}

// executor picks the session that runs calls on a branch (main when
// branchID is empty): the most recently joined non-viewer session there,
// preferring one of user (an agent's calls run in its own person's
// browser, not a colleague's).
func (h *Hub) executor(p *store.Project, branchID string, user ...string) *Session {
	h.mu.Lock()
	defer h.mu.Unlock()

	owner := ""
	if len(user) > 0 {
		owner = user[0]
	}
	pick := func(pr *project) *Session {
		if pr == nil {
			return nil
		}
		var any *Session
		for i := len(pr.sessions) - 1; i >= 0; i-- {
			s := pr.sessions[i]
			if s.Viewer || s.joining.Load() {
				continue
			}
			if owner == "" || s.User == owner {
				return s
			}
			if any == nil {
				any = s
			}
		}
		return any
	}
	// Main's calls run only in a tab on main: a proposal tab would put
	// them on the proposal.
	if branchID == "" {
		branchID = p.MainBranch
	}

	return pick(h.projects[key(p.ID, branchID)])
}

// BranchFollowTimeout bounds how long a call on a proposal branch waits
// for the browser, which has the project open, to switch to the branch.
var BranchFollowTimeout = 10 * time.Second

// waitExecutor polls for a session on the branch until timeout.
func (h *Hub) waitExecutor(ctx context.Context, p *store.Project, branchID string, timeout time.Duration) *Session {
	deadline := time.NewTimer(timeout)
	defer deadline.Stop()
	tick := time.NewTicker(50 * time.Millisecond)
	defer tick.Stop()

	for {
		select {
		case <-ctx.Done():
			return nil
		case <-deadline.C:
			return nil
		case <-tick.C:
			if s := h.executor(p, branchID); s != nil {
				return s
			}
		}
	}
}

// maxCallBudget caps how long one command may ask the server to wait for it.
const maxCallBudget = 15 * time.Minute

// callBudget is how long to wait for a command: the configured round trip,
// plus the time the command itself was told it may take. A command says so
// with a "timeout" argument in seconds (autoroute), and a batch or preview
// with the timeouts of its steps, which run one after the other.
func callBudget(base time.Duration, args json.RawMessage) time.Duration {
	var a struct {
		Timeout float64 `json:"timeout"`
		Steps   []struct {
			Args struct {
				Timeout float64 `json:"timeout"`
			} `json:"args"`
		} `json:"steps"`
	}
	if json.Unmarshal(args, &a) != nil {
		return base
	}
	asked := a.Timeout
	for _, st := range a.Steps {
		asked += st.Args.Timeout
	}
	if asked <= 0 {
		return base
	}
	return min(base+time.Duration(asked*float64(time.Second)), max(base, maxCallBudget))
}

// CallOptions tune where and how a command runs.
type CallOptions struct {
	// User is the person the agent works for; their tab runs the command.
	User string
	// Expect, when set, is the revision the agent based a change on: the
	// tab refuses the change when the design is at another one.
	Expect *int64
	// Wait for a proposal's tab to connect (it is opening) instead of
	// failing at once with ErrNoSession.
	Wait bool
}

// Call runs a command in a browser that has the branch open and waits for
// its result. The result is the command's JSON answer; a failed command
// returns its error message as err.
func (h *Hub) Call(ctx context.Context, p *store.Project, branchID, cmd string, args json.RawMessage, author string, opts ...CallOptions) (json.RawMessage, error) {
	var o CallOptions
	if len(opts) > 0 {
		o = opts[0]
	}
	s := h.executor(p, branchID, o.User)
	proposal := branchID != "" && branchID != p.MainBranch
	if s == nil && proposal && o.Wait {
		// A new proposal's tab opens a moment after start_proposal: wait for it.
		s = h.waitExecutor(ctx, p, branchID, BranchFollowTimeout)
	}
	if s == nil {
		if proposal {
			return nil, fmt.Errorf("the proposal branch is not open in a browser: ask the user to open its tab in Ket (the proposal banner on the project lists it); %w", ErrNoSession)
		}
		return nil, ErrNoSession
	}

	if len(args) == 0 {
		args = json.RawMessage("{}")
	}

	id := h.id("k")
	ch := make(chan callResult, 1)
	s.pending.Store(id, ch)
	defer s.pending.Delete(id)

	n, _ := s.agents.LoadOrStore(author, new(atomic.Int32))
	n.(*atomic.Int32).Add(1)
	defer func() {
		if n.(*atomic.Int32).Add(-1) == 0 {
			s.agents.Delete(author)
		}
	}()

	frame := map[string]any{"t": "call", "id": id, "cmd": cmd, "args": args, "author": author}
	if o.Expect != nil {
		frame["expect"] = *o.Expect
	}
	if err := s.send(ctx, frame); err != nil {
		return nil, fmt.Errorf("send to browser; %w", err)
	}

	wait := callBudget(h.cfg.CallTimeout, args)
	timer := time.NewTimer(wait)
	defer timer.Stop()

	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-timer.C:
		return nil, fmt.Errorf("the browser did not answer %s within %s; it may still be working: call cancel_operation, then read get_document before trying again (a long autoroute or a preview of several of them needs smaller steps or a smaller timeout)", cmd, wait)
	case r := <-ch:
		if !r.OK {
			if r.Error == "" {
				r.Error = "command failed"
			}
			return r.Result, &CommandError{Message: r.Error, Detail: r.Result}
		}
		return r.Result, nil
	}
}

// Activity shows what an agent is doing to everyone with the project open.
func (h *Hub) Activity(ctx context.Context, projectID, author, text string) {
	h.Notify(ctx, projectID, map[string]any{"t": "activity", "author": author, "name": h.AgentName(projectID, author), "text": text})
}

// BranchOpen reports whether a browser (not read-only) has the branch open
// and is ready for calls.
func (h *Hub) BranchOpen(p *store.Project, branchID string) bool {
	if branchID == "" {
		branchID = p.MainBranch
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if pr := h.projects[key(p.ID, branchID)]; pr != nil {
		for _, s := range pr.sessions {
			if !s.Viewer && !s.joining.Load() {
				return true
			}
		}
	}

	return false
}

// Notify sends a frame to every session of a project, on any branch.
func (h *Hub) Notify(ctx context.Context, projectID string, frame map[string]any) {
	h.mu.Lock()
	var targets []*project
	for _, pr := range h.projects {
		if pr.id == projectID {
			targets = append(targets, pr)
		}
	}
	h.mu.Unlock()

	for _, pr := range targets {
		h.broadcast(ctx, pr, nil, frame)
	}
}

// CommandError is a command that ran and failed in the browser; Message is
// written for the model to act on.
type CommandError struct {
	Message string
	Detail  json.RawMessage
}

func (e *CommandError) Error() string { return e.Message }
