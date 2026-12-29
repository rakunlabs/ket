package mcpserver

// Working together: several people and agents on one project. Agents see
// who else is there (get_presence), say what they do (set_status), leave
// notes for each other (add_note, get_notes, resolve_note) and claim the
// objects they change (claim, release), so another agent's change to them
// is refused until the claim ends. Every tool answer on a project also
// tells an agent what others changed since its last call and which notes
// arrived for it.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/rakunlabs/ket/internal/hub"
	"github.com/rakunlabs/ket/internal/store"
)

const (
	toolPresence = "get_presence"
	toolStatus   = "set_status"
	toolAddNote  = "add_note"
	toolNotes    = "get_notes"
	toolResolve  = "resolve_note"
	toolClaim    = "claim"
	toolRelease  = "release"
	toolActivity = "get_activity"
)

// collabTools answer without a browser.
var collabTools = map[string]bool{toolPresence: true, toolStatus: true, toolAddNote: true, toolNotes: true, toolResolve: true, toolClaim: true, toolRelease: true, toolActivity: true}

const (
	claimDefault = 15 * time.Minute
	claimMax     = 2 * time.Hour
)

func (t *Tools) collabList() []Tool {
	objects := `{"type":"array","items":{"type":"string"},"description":"Names of features, sketches, parameters, components (refs) or nets"}`
	return []Tool{
		{
			Name:        toolPresence,
			Description: "Who works on this project right now: people with it open (what they have selected, which view) and agents (name, status, what they work on, their proposal branch), the objects claimed and by whom, and the newest notes. Call it when you start on a project that others may work on, and before changing something big.",
			Schema:      t.schema(json.RawMessage(`{"type":"object","properties":{}}`)),
			ReadOnly:    true,
		},
		{
			Name:        toolActivity,
			Description: "Who changed the project and when, from the stored history (no browser needed): the last change (revision, command, author, time), each contributor with their number of changes and first/last time, and the newest changes with author and time. author: only that author's changes (an id from contributors); before: page back from a revision. Use it to catch up on a project before working on it, or to see what someone did.",
			Schema:      t.schema(json.RawMessage(`{"type":"object","properties":{"author":{"type":"string"},"limit":{"type":"integer","minimum":1,"maximum":200},"before":{"type":"integer","minimum":1}}}`)),
			ReadOnly:    true,
		},
		{
			Name:        toolStatus,
			Description: "Tell the others on the project who you are and what you are doing, shown in Ket next to your changes: name (short, e.g. \"enclosure-agent\"), status (\"routing the power nets\"), objects you work on. Set it when you start and when your task changes; done: true when you finish (releases your claims).",
			Schema:      t.schema(json.RawMessage(`{"type":"object","properties":{"name":{"type":"string","maxLength":40},"status":{"type":"string","maxLength":200},"objects":` + objects + `,"done":{"type":"boolean"}}}`)),
		},
		{
			Name:        toolAddNote,
			Description: "Leave a note on the project for the people and agents working on it: a question, a handover (\"wall is 2.5 now, check the lid fit\"), a request (\"don't touch usb_cutout, I'm moving the connector\"). to: one person or agent (their name or id from get_presence), else everyone. objects: what it is about. reply_to answers a note. Agents it is for see it in their next tool answer; people see it in Ket.",
			Schema:      t.schema(json.RawMessage(`{"type":"object","properties":{"text":{"type":"string","minLength":1,"maxLength":4000},"to":{"type":"string"},"objects":` + objects + `,"reply_to":{"type":"string"}},"required":["text"]}`)),
		},
		{
			Name:        toolNotes,
			Description: "Read the project's notes (open ones by default, oldest first): questions, handovers and requests from the people and agents on it. mine: only notes to you (or to everyone); since: an ISO time; resolved: include done ones.",
			Schema:      t.schema(json.RawMessage(`{"type":"object","properties":{"mine":{"type":"boolean"},"since":{"type":"string"},"resolved":{"type":"boolean"},"limit":{"type":"integer","minimum":1,"maximum":200}}}`)),
			ReadOnly:    true,
		},
		{
			Name:        toolResolve,
			Description: "Mark a note (and its replies) done, once you have answered or acted on it.",
			Schema:      t.schema(json.RawMessage(`{"type":"object","properties":{"id":{"type":"string"}},"required":["id"]}`)),
		},
		{
			Name:        toolClaim,
			Description: "Claim objects you are about to change (features, sketches, parameters, component refs, nets) for some minutes (default 15, max 120), so other agents' changes to them are refused until you release them or the claim runs out. Claim again to extend. Fails, listing who holds them, when another agent has any of them: pick other work, or add_note to that agent. People in Ket are told but not blocked.",
			Schema:      t.schema(json.RawMessage(`{"type":"object","properties":{"objects":` + objects + `,"minutes":{"type":"number","minimum":1,"maximum":120},"reason":{"type":"string","maxLength":200}},"required":["objects"]}`)),
		},
		{
			Name:        toolRelease,
			Description: "Release your claims (all of them, or the objects named) as soon as you are done with them.",
			Schema:      t.schema(json.RawMessage(`{"type":"object","properties":{"objects":` + objects + `}}`)),
		},
	}
}

// agentInfo is the hub's view of the caller.
func (call Call) agentInfo(branchID string) hub.AgentInfo {
	return hub.AgentInfo{Author: call.Author, Client: call.Client, User: call.User, Branch: branchID, Name: call.Agent}
}

func (t *Tools) collab(ctx context.Context, name string, args json.RawMessage, p *store.Project, call Call) (Result, error) {
	info := call.agentInfo(call.BranchID)
	switch name {
	case toolPresence:
		return t.presence(ctx, p, call)
	case toolActivity:
		var in struct {
			Author string `json:"author"`
			Limit  int    `json:"limit"`
			Before int64  `json:"before"`
		}
		if err := decodeArgs(args, &in); err != nil {
			return Result{}, err
		}
		if in.Limit == 0 {
			in.Limit = 20
		}
		return t.activity(ctx, p, call, in.Author, in.Before, in.Limit)
	case toolStatus:
		var in struct {
			Name    *string  `json:"name"`
			Status  *string  `json:"status"`
			Objects []string `json:"objects"`
			Done    bool     `json:"done"`
		}
		if err := decodeArgs(args, &in); err != nil {
			return Result{}, err
		}
		if in.Done {
			if _, err := t.store.ReleaseClaims(ctx, p.ID, call.Author, nil, false); err != nil {
				return Result{}, err
			}
			t.hub.LeaveAgent(ctx, p.ID, call.Author)
			t.hub.ClaimsChanged(ctx, p.ID)
			return jsonResult(map[string]any{"ok": true, "note": "You are no longer shown on the project; your claims are released."})
		}
		m, err := t.hub.SetAgentStatus(ctx, p.ID, info, in.Name, in.Status, in.Objects)
		if err != nil {
			return Result{}, err
		}
		return jsonResult(map[string]any{"ok": true, "you": m})
	case toolAddNote:
		var in struct {
			Text    string   `json:"text"`
			To      string   `json:"to"`
			Objects []string `json:"objects"`
			ReplyTo string   `json:"reply_to"`
		}
		if err := decodeArgs(args, &in); err != nil {
			return Result{}, err
		}
		if strings.TrimSpace(in.Text) == "" {
			return Result{}, errors.New("text is empty; write what the others should know")
		}
		me := t.hub.TouchAgent(ctx, p.ID, info, "")
		n, err := t.AddNote(ctx, p, store.Note{Author: call.Author, Name: me.Name, Text: strings.TrimSpace(in.Text), To: strings.TrimSpace(in.To), Objects: in.Objects, ReplyTo: optional(in.ReplyTo)})
		if err != nil {
			return Result{}, err
		}
		return jsonResult(map[string]any{"ok": true, "note": n})
	case toolNotes:
		var in struct {
			Mine     bool   `json:"mine"`
			Since    string `json:"since"`
			Resolved bool   `json:"resolved"`
			Limit    int    `json:"limit"`
		}
		if err := decodeArgs(args, &in); err != nil {
			return Result{}, err
		}
		q := store.NoteQuery{Resolved: in.Resolved, Limit: in.Limit}
		if in.Since != "" {
			at, err := time.Parse(time.RFC3339, in.Since)
			if err != nil {
				return Result{}, fmt.Errorf("since must be an ISO time like 2026-12-08T10:00:00Z: %v", err)
			}
			q.After = at
		}
		list, err := t.store.Notes(ctx, p.ID, q)
		if err != nil {
			return Result{}, err
		}
		me := t.hub.TouchAgent(ctx, p.ID, info, "")
		if in.Mine {
			list = slices.DeleteFunc(list, func(n *store.Note) bool { return !n.For(call.Author, me.Name) })
		}
		t.hub.TakeUnread(p.ID, call.Author)
		return jsonResult(map[string]any{"notes": list, "you": me.Name})
	case toolResolve:
		var in struct {
			ID string `json:"id"`
		}
		if err := decodeArgs(args, &in); err != nil {
			return Result{}, err
		}
		n, err := t.store.ResolveNote(ctx, p.ID, in.ID, call.Author)
		if err != nil {
			return Result{}, fmt.Errorf("%v; get_notes lists the open notes", err)
		}
		t.hub.Notify(ctx, p.ID, map[string]any{"t": "note", "event": "resolved", "note": n})
		return jsonResult(map[string]any{"ok": true})
	case toolClaim:
		var in struct {
			Objects []string `json:"objects"`
			Minutes float64  `json:"minutes"`
			Reason  string   `json:"reason"`
		}
		if err := decodeArgs(args, &in); err != nil {
			return Result{}, err
		}
		objects := cleanNames(in.Objects)
		if len(objects) == 0 {
			return Result{}, errors.New("name the objects to claim (features, sketches, parameters, component refs or nets)")
		}
		ttl := claimDefault
		if in.Minutes > 0 {
			ttl = min(time.Duration(in.Minutes*float64(time.Minute)), claimMax)
		}
		me := t.hub.TouchAgent(ctx, p.ID, info, "")
		held, err := t.store.ClaimObjects(ctx, p.ID, call.Author, me.Name, strings.TrimSpace(in.Reason), objects, ttl)
		if err != nil {
			return Result{}, err
		}
		if len(held) > 0 {
			return Result{}, fmt.Errorf("not claimed: %s; work on something else, add_note to them, or wait", describeClaims(held))
		}
		t.hub.ClaimsChanged(ctx, p.ID)
		return jsonResult(map[string]any{"ok": true, "claimed": objects, "until": time.Now().Add(ttl).UTC().Format(time.RFC3339), "note": "Release them when you are done (release); claim again to extend."})
	case toolRelease:
		var in struct {
			Objects []string `json:"objects"`
		}
		if err := decodeArgs(args, &in); err != nil {
			return Result{}, err
		}
		n, err := t.store.ReleaseClaims(ctx, p.ID, call.Author, cleanNames(in.Objects), false)
		if err != nil {
			return Result{}, err
		}
		t.hub.ClaimsChanged(ctx, p.ID)
		return jsonResult(map[string]any{"ok": true, "released": n})
	}

	return Result{}, fmt.Errorf("unknown tool %q", name)
}

// AddNote stores a note and tells the project's tabs and agents.
func (t *Tools) AddNote(ctx context.Context, p *store.Project, n store.Note) (*store.Note, error) {
	out, err := t.store.AddNote(ctx, p.ID, n)
	if err != nil {
		return nil, err
	}
	t.hub.NoteAdded(p.ID, out)
	t.hub.Notify(ctx, p.ID, map[string]any{"t": "note", "event": "added", "note": out})

	return out, nil
}

func optional(s string) *string {
	if strings.TrimSpace(s) == "" {
		return nil
	}
	s = strings.TrimSpace(s)

	return &s
}

func cleanNames(list []string) []string {
	out := []string{}
	for _, s := range list {
		if s = strings.TrimSpace(s); s != "" && !slices.Contains(out, s) {
			out = append(out, s)
		}
	}

	return out
}

func describeClaims(list []store.Claim) string {
	parts := make([]string, 0, len(list))
	for _, c := range list {
		who := c.Name
		if who == "" {
			who = c.Author
		}
		s := fmt.Sprintf("%s is claimed by %s until %s", c.Object, who, c.Until.UTC().Format("15:04 UTC"))
		if c.Reason != "" {
			s += " (" + c.Reason + ")"
		}
		parts = append(parts, s)
	}

	return strings.Join(parts, "; ")
}

func (t *Tools) presence(ctx context.Context, p *store.Project, call Call) (Result, error) {
	me := t.hub.TouchAgent(ctx, p.ID, call.agentInfo(call.BranchID), "")
	members := t.hub.Presence(p.ID)
	people, agents := []hub.Member{}, []hub.Member{}
	for _, m := range members {
		if m.Kind == "person" {
			people = append(people, m)
		} else if m.ID != call.Author {
			agents = append(agents, m)
		}
	}
	notes, err := t.store.Notes(ctx, p.ID, store.NoteQuery{Limit: 10})
	if err != nil {
		return Result{}, err
	}
	st, err := t.store.BranchState(ctx, branchOr(p, call.BranchID))
	if err != nil {
		return Result{}, err
	}
	branches, err := t.store.Branches(ctx, p.ID)
	if err != nil {
		return Result{}, err
	}
	proposals := []map[string]any{}
	for _, b := range branches {
		if b.ParentID != nil {
			proposals = append(proposals, map[string]any{"id": b.ID, "name": b.Name, "from_revision": b.BaseSeq, "revision": b.HeadSeq})
		}
	}
	t.hub.TakeUnread(p.ID, call.Author)

	return jsonResult(map[string]any{
		"you":         me,
		"revision":    st.Head,
		"people":      people,
		"agents":      agents,
		"claims":      t.hub.Claims(ctx, p.ID),
		"open_notes":  notes,
		"proposals":   proposals,
		"how_to_work": "Say what you do (set_status), claim the objects you change (claim) and release them after, leave notes for handovers and questions (add_note). Pass expect_revision on a change that must not land on a design someone else changed meanwhile.",
	})
}

// activity reports who changed a project and when, with display names.
func (t *Tools) activity(ctx context.Context, p *store.Project, call Call, author string, before int64, limit int) (Result, error) {
	branch := branchOr(p, call.BranchID)
	act, err := t.store.BranchActivity(ctx, branch)
	if err != nil {
		return Result{}, err
	}
	changes, err := t.store.History(ctx, branch, author, before, limit)
	if err != nil {
		return Result{}, err
	}
	type contributor struct {
		store.Contributor
		Name string `json:"name"`
		You  bool   `json:"you,omitempty"`
	}
	people := make([]contributor, 0, len(act.Contributors))
	for _, c := range act.Contributors {
		people = append(people, contributor{Contributor: c, Name: t.displayName(p.ID, c.Author), You: c.Author == call.Author})
	}
	type change struct {
		store.LastChange
		Name string `json:"name"`
	}
	list := make([]change, 0, len(changes))
	for _, c := range changes {
		list = append(list, change{LastChange: c, Name: t.displayName(p.ID, c.Author)})
	}
	out := map[string]any{"project": p.Name, "revision": act.Revision, "contributors": people, "changes": list}
	if act.Last != nil {
		out["last_change"] = change{LastChange: *act.Last, Name: t.displayName(p.ID, act.Last.Author)}
	}
	if len(changes) == limit && len(changes) > 0 {
		out["more_before"] = changes[len(changes)-1].Seq
	}
	if call.BranchID != "" {
		out["branch"] = "proposal (your changes are not on the design until accepted)"
	}

	return jsonResult(out)
}

// displayName is how an author shows: an agent's set_status name, a
// person's user name, else a short description.
func (t *Tools) displayName(projectID, author string) string {
	if n := t.hub.AgentName(projectID, author); n != "" {
		return n
	}
	switch {
	case strings.HasPrefix(author, "user:"):
		return strings.TrimPrefix(author, "user:")
	case author == "user" || author == "":
		return "user"
	case strings.HasPrefix(author, "ai:") && strings.Contains(author, "@"):
		return "assistant of " + author[strings.LastIndex(author, "@")+1:]
	case strings.HasPrefix(author, "ai:"):
		return "assistant"
	case strings.Contains(author, "@"):
		return "agent of " + author[strings.LastIndex(author, "@")+1:]
	}

	return "agent"
}

func branchOr(p *store.Project, branchID string) string {
	if branchID != "" {
		return branchID
	}

	return p.MainBranch
}

// nameKeys are the argument fields that name objects of the design.
var nameKeys = map[string]bool{
	"name": true, "names": true, "target": true, "targets": true, "feature": true, "features": true,
	"sketch": true, "body": true, "bodies": true, "tools": true, "base": true, "ref": true, "refs": true,
	"net": true, "nets": true, "parameter": true, "of": true, "source": true, "from": true, "to": true, "with": true,
}

// touchedObjects collects the names a change's arguments refer to:
// features, sketches, parameters, component refs and nets, also inside
// batch steps and lists of parameters, nets or components.
func touchedObjects(args json.RawMessage) []string {
	var v any
	if json.Unmarshal(args, &v) != nil {
		return nil
	}
	out := map[string]bool{}
	var walk func(v any, depth int)
	add := func(v any) {
		switch x := v.(type) {
		case string:
			if x != "" && len(x) <= 120 {
				out[x] = true
			}
		case []any:
			for _, e := range x {
				if s, ok := e.(string); ok && s != "" && len(s) <= 120 {
					out[s] = true
				}
			}
		}
	}
	walk = func(v any, depth int) {
		if depth > 6 {
			return
		}
		switch x := v.(type) {
		case map[string]any:
			for k, e := range x {
				if k == projectProp {
					continue
				}
				if nameKeys[k] {
					add(e)
				}
				switch e.(type) {
				case map[string]any, []any:
					// Lists of objects with names (parameters, nets, steps' args).
					if k == "parameters" || k == "nets" || k == "components" || k == "steps" || k == "args" || k == "moves" || k == "parts" {
						walk(e, depth+1)
					}
				}
			}
		case []any:
			for _, e := range x {
				walk(e, depth+1)
			}
		}
	}
	walk(v, 0)
	list := make([]string, 0, len(out))
	for k := range out {
		list = append(list, k)
	}
	sort.Strings(list)

	return list
}

// wholeDesign are the changes that replace everything, claimed objects included.
var wholeDesign = map[string]bool{"restore_version": true, "import_project": true}

// checkClaims refuses a change to objects another agent has claimed.
func (t *Tools) checkClaims(ctx context.Context, p *store.Project, author, cmd string, args json.RawMessage) error {
	if t.store == nil || planCommands[cmd] {
		return nil
	}
	claims, err := t.store.Claims(ctx, p.ID)
	if err != nil || len(claims) == 0 {
		return err
	}
	touched := touchedObjects(args)
	var held []store.Claim
	for _, c := range claims {
		if c.Author != author && (wholeDesign[cmd] || slices.ContainsFunc(touched, func(name string) bool { return claimCovers(c.Object, name) })) {
			held = append(held, c)
		}
	}
	if len(held) == 0 {
		return nil
	}

	return fmt.Errorf("not changed: %s. Work on something else, add_note to them (to: their name) to ask, or wait for the claim to end; get_presence lists the claims", describeClaims(held))
}

// whileAway tells an agent what others changed since its last call on the
// branch, and which notes arrived for it.
func (t *Tools) whileAway(ctx context.Context, p *store.Project, author, branchID string, prev, head int64) string {
	var lines []string
	if prev >= 0 && prev != head {
		if head < prev {
			lines = append(lines, fmt.Sprintf("- the design went back from revision %d to %d (someone undid changes)", prev, head))
		} else if ops, err := t.store.OpsMeta(ctx, branchOr(p, branchID), prev, head); err == nil {
			n := 0
			for _, o := range ops {
				if o.Author == author {
					continue
				}
				n++
				if n > 8 {
					continue
				}
				who := t.hub.AgentName(p.ID, o.Author)
				if who == "" {
					who = o.Author
				}
				msg := o.Message
				if msg == "" {
					msg = o.Cmd
				}
				if r := []rune(msg); len(r) > 140 {
					msg = string(r[:140]) + "…"
				}
				lines = append(lines, fmt.Sprintf("- #%d by %s: %s", o.Seq, who, msg))
			}
			if n > 8 {
				lines = append(lines, fmt.Sprintf("- … and %d more changes by others", n-8))
			}
		}
	}
	for _, u := range t.hub.TakeUnread(p.ID, author) {
		lines = append(lines, "- "+u+" (get_notes, reply with add_note reply_to)")
	}
	if len(lines) == 0 {
		return ""
	}

	return fmt.Sprintf("\n\n[others on this project, now at revision %d]\n%s", head, strings.Join(lines, "\n"))
}
