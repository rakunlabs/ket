package hub

// Presence: who works on a project right now. People are the signed-in
// users with a tab open (what each one has selected, which view); agents
// are the MCP clients that called a tool on the project
// lately (their name, what they say they are doing, the objects they work
// on). Every tab of the project gets the list as it changes:
//
//	{"t":"presence","people":[...],"agents":[...],"claims":[...]}
//
// browser → server, when the selection or view changes:
//
//	{"t":"presence","selected":"case_body","view":"3d"}

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/rakunlabs/ket/internal/store"
)

// AgentIdle is how long an agent stays present after its last call.
var AgentIdle = 10 * time.Minute

// Member is one person or agent working on a project.
type Member struct {
	// ID is the author id ops carry ("user:ana", "mcp:<session>@ana").
	ID   string `json:"id"`
	Kind string `json:"kind"` // person | agent
	Name string `json:"name"`
	// User is the person an agent works for ("user:ana"), when known.
	User string `json:"user,omitempty"`
	// Status is what the agent said it is doing (set_status).
	Status string `json:"status,omitempty"`
	// Objects are the names it has selected or works on.
	Objects []string `json:"objects,omitempty"`
	View    string   `json:"view,omitempty"`
	// Branch is the proposal branch it is on; empty = main.
	Branch   string    `json:"branch,omitempty"`
	Tabs     int       `json:"tabs,omitempty"`
	Command  string    `json:"last_command,omitempty"`
	Since    time.Time `json:"since"`
	LastSeen time.Time `json:"last_seen"`
}

type agentState struct {
	Member
	// unread notes addressed to the agent (or to everyone) since its last call.
	unread []string
	// seen is the head the agent saw after its last call, by branch.
	seen map[string]int64
}

// AgentInfo is what a tool call tells the hub about its agent.
type AgentInfo struct {
	Author string
	// Client is the MCP client's name ("opencode", "claude-code"), for the default name.
	Client string
	User   string
	Branch string
	// Name is what the agent calls itself on this call (the agent argument).
	Name string
}

func shortID(author string) string {
	id := author
	if i := strings.IndexByte(id, ':'); i >= 0 {
		id = id[i+1:]
	}
	if i := strings.IndexByte(id, '@'); i >= 0 {
		id = id[:i]
	}
	if len(id) > 4 {
		id = id[len(id)-4:]
	}

	return strings.ToLower(id)
}

func defaultName(info AgentInfo) string {
	if info.Name != "" {
		return info.Name
	}
	client := strings.ToLower(strings.TrimSpace(info.Client))
	client = strings.Map(func(r rune) rune {
		if r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '-' {
			return r
		}
		return '-'
	}, client)
	if client == "" {
		client = "agent"
	}

	return client + "-" + shortID(info.Author)
}

// TouchAgent records a tool call of an agent on a project and returns
// its state. A new agent is announced to the project's tabs.
func (h *Hub) TouchAgent(ctx context.Context, projectID string, info AgentInfo, command string) Member {
	now := time.Now()
	h.mu.Lock()
	m := h.agents[projectID]
	if m == nil {
		m = map[string]*agentState{}
		h.agents[projectID] = m
	}
	a := m[info.Author]
	fresh := a == nil || now.Sub(a.LastSeen) > AgentIdle
	if a == nil {
		a = &agentState{Member: Member{ID: info.Author, Kind: "agent", Name: defaultName(info), Since: now}, seen: map[string]int64{}}
		m[info.Author] = a
	}
	if info.User != "" {
		a.User = info.User
	}
	moved := a.Branch != info.Branch
	a.Branch = info.Branch
	a.LastSeen = now
	if command != "" {
		a.Command = command
	}
	out := a.Member
	h.mu.Unlock()

	if fresh || moved {
		h.BroadcastPresence(ctx, projectID)
	}

	return out
}

// SetAgentStatus sets an agent's name, status and the objects it works on
// (nil leaves them as they are). A name another present agent uses is refused.
func (h *Hub) SetAgentStatus(ctx context.Context, projectID string, info AgentInfo, name, status *string, objects []string) (Member, error) {
	h.TouchAgent(ctx, projectID, info, "")
	h.mu.Lock()
	a := h.agents[projectID][info.Author]
	if a == nil {
		h.mu.Unlock()
		return Member{}, errors.New("you left the project meanwhile; call set_status again")
	}
	if name != nil {
		n := strings.TrimSpace(*name)
		if n == "" {
			n = defaultName(info)
		}
		for id, other := range h.agents[projectID] {
			if id != info.Author && strings.EqualFold(other.Name, n) && time.Since(other.LastSeen) < AgentIdle {
				h.mu.Unlock()
				return Member{}, fmt.Errorf("another agent on this project is called %q; pick another name", n)
			}
		}
		a.Name = n
	}
	if status != nil {
		a.Status = strings.TrimSpace(*status)
	}
	if objects != nil {
		a.Objects = slices.Clone(objects)
	}
	out := a.Member
	h.mu.Unlock()

	h.BroadcastPresence(ctx, projectID)

	return out, nil
}

// LeaveAgent forgets an agent on a project (it said it is done).
func (h *Hub) LeaveAgent(ctx context.Context, projectID, author string) {
	h.mu.Lock()
	delete(h.agents[projectID], author)
	h.mu.Unlock()
	h.BroadcastPresence(ctx, projectID)
}

// AgentName is the name an agent goes by on a project ("" when unknown).
func (h *Hub) AgentName(projectID, author string) string {
	h.mu.Lock()
	defer h.mu.Unlock()
	if a := h.agents[projectID][author]; a != nil {
		return a.Name
	}

	return ""
}

// NoteAdded queues a note for the present agents it is addressed to, so
// their next tool call tells them.
func (h *Hub) NoteAdded(projectID string, n *store.Note) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for id, a := range h.agents[projectID] {
		if id == n.Author || !n.For(id, a.Name) {
			continue
		}
		from := n.Name
		if from == "" {
			from = n.Author
		}
		text := n.Text
		if r := []rune(text); len(r) > 160 {
			text = string(r[:160]) + "…"
		}
		a.unread = append(a.unread, fmt.Sprintf("note %s from %s: %s", n.ID, from, text))
		if len(a.unread) > 10 {
			a.unread = a.unread[len(a.unread)-10:]
		}
	}
}

// TakeUnread returns and clears the notes queued for an agent.
func (h *Hub) TakeUnread(projectID, author string) []string {
	h.mu.Lock()
	defer h.mu.Unlock()
	a := h.agents[projectID][author]
	if a == nil {
		return nil
	}
	out := a.unread
	a.unread = nil

	return out
}

// SeenHead swaps the head an agent last saw on a branch for head and
// returns the old one (-1 the first time).
func (h *Hub) SeenHead(projectID, author, branchID string, head int64) int64 {
	h.mu.Lock()
	defer h.mu.Unlock()
	a := h.agents[projectID][author]
	if a == nil {
		return -1
	}
	old, ok := a.seen[branchID]
	a.seen[branchID] = head
	if !ok {
		return -1
	}

	return old
}

// Presence lists who works on a project: people with a tab open and agents
// that called a tool within AgentIdle.
func (h *Hub) Presence(projectID string) []Member {
	now := time.Now()
	h.mu.Lock()
	defer h.mu.Unlock()

	people := map[string]*Member{}
	for _, pr := range h.projects {
		if pr.id != projectID {
			continue
		}
		for _, s := range pr.sessions {
			id := s.User
			if id == "" {
				id = "user"
			}
			p := people[id]
			if p == nil {
				name := strings.TrimPrefix(id, "user:")
				if id == "user" {
					name = "you"
				}
				p = &Member{ID: id, Kind: "person", Name: name, Since: s.joined, LastSeen: now}
				people[id] = p
			}
			p.Tabs++
			if s.joined.Before(p.Since) {
				p.Since = s.joined
			}
			if s.selected != "" && !slices.Contains(p.Objects, s.selected) {
				p.Objects = append(p.Objects, s.selected)
			}
			if s.view != "" {
				p.View = s.view
			}
			if !pr.main {
				p.Branch = pr.branch
			}
		}
	}

	out := make([]Member, 0, len(people))
	for _, p := range people {
		out = append(out, *p)
	}
	for id, a := range h.agents[projectID] {
		if now.Sub(a.LastSeen) > AgentIdle {
			delete(h.agents[projectID], id)
			continue
		}
		out = append(out, a.Member)
	}
	if len(h.agents[projectID]) == 0 {
		delete(h.agents, projectID)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Kind != out[j].Kind {
			return out[i].Kind == "person"
		}
		return out[i].Since.Before(out[j].Since)
	})

	return out
}

// PresenceDelay gathers presence changes (selections, joins, calls) that
// come close together into one broadcast.
var PresenceDelay = 250 * time.Millisecond

// claimsTTL bounds how long cached claims are used: claims also end by time.
const claimsTTL = 30 * time.Second

type cachedClaims struct {
	list []store.Claim
	at   time.Time
}

// Claims are the project's unexpired claims (none without a store), from a
// short cache that ClaimsChanged clears.
func (h *Hub) Claims(ctx context.Context, projectID string) []store.Claim {
	if h.store == nil {
		return []store.Claim{}
	}
	now := time.Now()
	h.mu.Lock()
	c, ok := h.claims[projectID]
	h.mu.Unlock()
	if ok && now.Sub(c.at) < claimsTTL {
		live := make([]store.Claim, 0, len(c.list))
		for _, cl := range c.list {
			if cl.Until.After(now) {
				live = append(live, cl)
			}
		}
		return live
	}
	list, err := h.store.Claims(ctx, projectID)
	if err != nil {
		return []store.Claim{}
	}
	h.mu.Lock()
	h.claims[projectID] = cachedClaims{list: list, at: now}
	h.mu.Unlock()

	return list
}

// ClaimsChanged drops the cached claims of a project and tells its tabs.
func (h *Hub) ClaimsChanged(ctx context.Context, projectID string) {
	h.mu.Lock()
	delete(h.claims, projectID)
	h.mu.Unlock()
	h.BroadcastPresence(ctx, projectID)
}

// BroadcastPresence sends the project's presence and claims to its tabs, a
// moment later: changes that arrive meanwhile share the one broadcast.
func (h *Hub) BroadcastPresence(_ context.Context, projectID string) {
	h.mu.Lock()
	if h.pendingPresence[projectID] {
		h.mu.Unlock()
		return
	}
	h.pendingPresence[projectID] = true
	h.mu.Unlock()

	time.AfterFunc(PresenceDelay, func() {
		h.mu.Lock()
		delete(h.pendingPresence, projectID)
		h.mu.Unlock()
		h.sendPresence(context.Background(), projectID)
	})
}

func (h *Hub) sendPresence(ctx context.Context, projectID string) {
	members := h.Presence(projectID)
	people, agents := []Member{}, []Member{}
	for _, m := range members {
		if m.Kind == "person" {
			people = append(people, m)
		} else {
			agents = append(agents, m)
		}
	}
	h.Notify(ctx, projectID, map[string]any{"t": "presence", "people": people, "agents": agents, "claims": h.Claims(ctx, projectID)})
}
