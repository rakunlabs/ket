package mcpserver

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/rakunlabs/ket/internal/hub"
	"github.com/rakunlabs/ket/internal/store"
)

// visibleProjects lists the projects the caller may see.
func (t *Tools) visibleProjects(ctx context.Context) ([]*store.Project, error) {
	if t.access != nil {
		return t.access.Visible(ctx)
	}

	return t.store.ListProjects(ctx)
}

// openProjects are the visible projects a browser has open.
func (t *Tools) openProjects(ctx context.Context) ([]*store.Project, error) {
	projects, err := t.visibleProjects(ctx)
	if err != nil {
		return nil, err
	}
	var open []*store.Project
	for _, p := range projects {
		if t.hub.Sessions(p.ID) > 0 {
			open = append(open, p)
		}
	}

	return open, nil
}

// project resolves the project of a call: the project argument, else the
// one this MCP session chose last (project, open_project, create_project),
// else the only one open in a browser. With none, the agent is asked to
// pick one itself: it may open any project, Ket's project list need not
// show one.
func (t *Tools) project(ctx context.Context, m map[string]json.RawMessage, call Call) (*store.Project, error) {

	var ref string
	if raw, ok := m[projectProp]; ok {
		_ = json.Unmarshal(raw, &ref)
	}
	if ref != "" {
		p, err := t.findProject(ctx, ref)
		if err == nil {
			t.setCurrent(call.Author, p.ID)
		}
		return p, err
	}

	if id := t.currentOf(call.Author); id != "" {
		if p, err := t.findProject(ctx, id); err == nil {
			return p, nil
		}
		t.setCurrent(call.Author, "")
	}
	// A subagent works where the session that started it does.
	if call.Session != "" && call.Session != call.Author {
		if id := t.currentOf(call.Session); id != "" {
			if p, err := t.findProject(ctx, id); err == nil {
				return p, nil
			}
		}
	}

	open, err := t.openProjects(ctx)
	if err != nil {
		return nil, err
	}
	switch len(open) {
	case 1:
		// Not remembered: the user may open another project next, and then the agent should ask.
		return open[0], nil
	case 0:
		return nil, t.pickProjectError(ctx)
	default:
		names := make([]string, 0, len(open))
		for _, p := range open {
			names = append(names, fmt.Sprintf("%q (%s)", p.Name, p.ID))
		}
		slices.Sort(names)
		return nil, fmt.Errorf("several projects are open, pass project: one of %s", strings.Join(names, ", "))
	}
}

// pickProjectError asks the agent to choose a project when none is open,
// listing a few it can see so it does not need another call.
func (t *Tools) pickProjectError(ctx context.Context) error {
	const msg = "no project is chosen yet: call open_project (or pass project) with the one the user means, or create_project for a new one; the user does not need to open it in Ket, it opens in a tab by itself"
	projects, err := t.visibleProjects(ctx)
	if err != nil || len(projects) == 0 {
		return errors.New(msg + " (there are no projects yet)")
	}
	slices.SortFunc(projects, func(a, b *store.Project) int { return b.UpdatedAt.Compare(a.UpdatedAt) })
	const show = 10
	names := make([]string, 0, show)
	for _, p := range projects[:min(show, len(projects))] {
		names = append(names, fmt.Sprintf("%q (%s)", p.Name, p.ID))
	}
	more := ""
	if len(projects) > show {
		more = fmt.Sprintf(" and %d more (list_projects)", len(projects)-show)
	}

	return fmt.Errorf("%s. Projects, newest first: %s%s", msg, strings.Join(names, ", "), more)
}

// findProject resolves an id, or a name among the projects the caller may
// see: another user's newer project with the same name does not hide one's own.
func (t *Tools) findProject(ctx context.Context, ref string) (*store.Project, error) {
	if t.access == nil || !t.access.On() {
		return t.store.FindProject(ctx, ref)
	}
	if p, err := t.store.GetProject(ctx, ref); err == nil {
		return p, nil
	} else if !errors.Is(err, store.ErrNotFound) {
		return nil, err
	}
	page, err := t.access.Search(ctx, store.ProjectQuery{Q: ref, Limit: 100})
	if err != nil {
		return nil, err
	}
	for _, p := range page.Items {
		if strings.EqualFold(p.Name, ref) {
			return p, nil
		}
	}

	return nil, fmt.Errorf("no project %q you can see; pass an id or exact name from list_projects; %w", ref, store.ErrNotFound)
}

// subject is the signed-in user the call acts for, "" without accounts.
func (t *Tools) subject(ctx context.Context) string {
	if t.access == nil {
		return ""
	}

	return t.access.Subject(ctx)
}

func (t *Tools) openClose(ctx context.Context, name string, args json.RawMessage, author string) (Result, error) {
	var in struct {
		Project  string `json:"project"`
		Activate *bool  `json:"activate"`
	}
	if err := decodeArgs(args, &in); err != nil {
		return Result{}, err
	}
	if strings.TrimSpace(in.Project) == "" {
		return Result{}, errors.New("project is required: an id or name from list_projects")
	}
	p, err := t.findProject(ctx, in.Project)
	if err != nil {
		return Result{}, err
	}
	if p, err = t.need(ctx, p, true); err != nil {
		return Result{}, err
	}

	if name == toolCloseProject {
		if t.currentOf(author) == p.ID {
			t.setCurrent(author, "")
		}
		if err := t.hub.CloseProject(ctx, t.subject(ctx), p.ID); err != nil {
			return Result{}, err
		}
		return jsonResult(map[string]any{"ok": true, "project": p.Name, "note": "The tab is closed; the design is saved."})
	}

	t.setCurrent(author, p.ID)
	was, err := t.hub.OpenProject(ctx, t.subject(ctx), p, in.Activate == nil || *in.Activate)
	if err != nil {
		if errors.Is(err, hub.ErrNoApp) {
			// No Ket window: commands still go to this project and open it once a window is there.
			return jsonResult(map[string]any{"ok": false, "id": p.ID, "project": p.Name, "note": "Ket is not open in the user's browser, so no tab was opened. Later calls without project go to this one; ask the user to open Ket (any page) so commands can run."})
		}
		return Result{}, err
	}
	note := "Opened in a new tab; commands can run on it now."
	if was {
		note = "Already open in a browser; commands can run on it now."
	}
	out := map[string]any{"ok": true, "id": p.ID, "project": p.Name, "note": note}
	if act, err := t.store.BranchActivity(ctx, p.MainBranch); err == nil {
		out["revision"] = act.Revision
		if act.Last != nil {
			out["last_change"] = map[string]any{"seq": act.Last.Seq, "by": t.displayName(p.ID, act.Last.Author), "cmd": act.Last.Cmd, "message": act.Last.Message, "at": act.Last.At}
		}
		if len(act.Contributors) > 1 {
			names := []string{}
			for _, c := range act.Contributors {
				names = append(names, t.displayName(p.ID, c.Author))
			}
			out["contributors"] = names
		}
	}
	if here := t.hub.Presence(p.ID); len(here) > 0 {
		names := []string{}
		for _, m := range here {
			names = append(names, m.Name)
		}
		out["working_now"] = names
		out["hint"] = "Others work on this project: get_presence and get_activity before changing it."
	}

	return jsonResult(out)
}

// reload reloads the user's windows and waits until the projects that were
// open have a connected tab again (or a timeout).
func (t *Tools) reload(ctx context.Context) (Result, error) {
	open, err := t.openProjects(ctx)
	if err != nil {
		return Result{}, err
	}

	n, err := t.hub.ReloadWindows(ctx, t.subject(ctx))
	if err != nil {
		return Result{}, err
	}

	// Tabs drop and come back; wait for the drop first so we do not see the old ones.
	deadline := time.Now().Add(hub.OpenTimeout)
	select {
	case <-ctx.Done():
		return Result{}, ctx.Err()
	case <-time.After(800 * time.Millisecond):
	}
	var missing []string
	for {
		missing = missing[:0]
		for _, p := range open {
			if t.hub.Sessions(p.ID) == 0 {
				missing = append(missing, p.Name)
			}
		}
		if len(missing) == 0 || time.Now().After(deadline) {
			break
		}
		select {
		case <-ctx.Done():
			return Result{}, ctx.Err()
		case <-time.After(200 * time.Millisecond):
		}
	}

	out := map[string]any{"ok": len(missing) == 0, "windows": n, "build": t.hub.CurrentBuild()}
	if len(missing) > 0 {
		out["note"] = "Reloaded, but these projects did not reconnect yet: " + strings.Join(missing, ", ") + "; try open_project"
	} else {
		out["note"] = "Reloaded; the windows run the current UI and commands can run now."
	}

	return jsonResult(out)
}

// createProject makes a project, from a template when asked, and opens it.
func (t *Tools) createProject(ctx context.Context, args json.RawMessage, call Call) (Result, error) {
	var in struct {
		Name        string `json:"name"`
		Description string `json:"description"`
		Template    string `json:"template"`
		Activate    *bool  `json:"activate"`
	}
	if err := decodeArgs(args, &in); err != nil {
		return Result{}, err
	}
	if strings.TrimSpace(in.Name) == "" {
		return Result{}, errors.New("name is required")
	}
	var tpl *store.Template
	if in.Template != "" {
		var err error
		if tpl, err = t.store.GetTemplate(ctx, "template", in.Template); err != nil {
			return Result{}, fmt.Errorf("no template %q; list_templates shows them", in.Template)
		}
	}
	p, err := t.store.CreateProjectWith(ctx, in.Name, in.Description, t.subject(ctx), store.TemplateOp(tpl), call.Author)
	if err != nil {
		return Result{}, err
	}
	out := map[string]any{"id": p.ID, "name": p.Name}
	t.setCurrent(call.Author, p.ID)
	if _, err := t.hub.OpenProject(ctx, t.subject(ctx), p, in.Activate == nil || *in.Activate); err != nil {
		out["note"] = "Created, but not opened: " + err.Error()
	} else {
		out["note"] = "Created and open in a tab of the user's Ket window; modelling commands can run now."
	}
	return jsonResult(out)
}

// serverBlock replaces insert_block's block (a server block by name) with
// its text in data.
func (t *Tools) serverBlock(ctx context.Context, m map[string]json.RawMessage) error {
	var b string
	raw, has := m["block"]
	delete(m, "block")
	if !has || json.Unmarshal(raw, &b) != nil || b == "" {
		return nil
	}
	if d, ok := m["data"]; ok && string(d) != "null" {
		return errors.New("give block (a server block by name) or data (a .ket file text), not both")
	}
	tpl, err := t.store.GetTemplate(ctx, "block", b)
	if err != nil {
		return fmt.Errorf("no block %q; list_templates kind block shows them", b)
	}
	m["data"], _ = json.Marshal(tpl.Data)

	return nil
}
func (t *Tools) listProjects(ctx context.Context) (Result, error) {
	projects, err := t.visibleProjects(ctx)
	if err != nil {
		return Result{}, err
	}

	type item struct {
		ID         string    `json:"id"`
		Name       string    `json:"name"`
		Open       bool      `json:"open_in_browser"`
		Changes    int64     `json:"changes"`
		Access     string    `json:"access,omitempty"`
		LastChange string    `json:"last_change,omitempty"`
		ChangedAt  time.Time `json:"changed_at,omitzero"`
		WorkingNow []string  `json:"working_now,omitempty"`
	}
	ids := make([]string, 0, len(projects))
	for _, p := range projects {
		ids = append(ids, p.ID)
	}
	last, err := t.store.LastChanges(ctx, ids)
	if err != nil {
		return Result{}, err
	}
	out := make([]item, 0, len(projects))
	for _, p := range projects {
		it := item{ID: p.ID, Name: p.Name, Open: t.hub.Sessions(p.ID) > 0, Changes: p.Head, Access: p.Access}
		if l, ok := last[p.ID]; ok {
			msg := l.Message
			if msg == "" {
				msg = l.Cmd
			}
			if r := []rune(msg); len(r) > 80 {
				msg = string(r[:80]) + "…"
			}
			it.LastChange = fmt.Sprintf("#%d by %s: %s", l.Seq, t.displayName(p.ID, l.Author), msg)
			it.ChangedAt = l.At
		}
		for _, m := range t.hub.Presence(p.ID) {
			it.WorkingNow = append(it.WorkingNow, m.Name)
		}
		out = append(out, it)
	}

	return jsonResult(out)
}
