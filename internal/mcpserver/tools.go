// Package mcpserver turns the command catalog into tools. The same Tools
// value backs the MCP endpoint and the built-in chat agent, so an external
// agent and the in-app one see exactly the same capabilities.
package mcpserver

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/rakunlabs/ket/internal/access"
	"github.com/rakunlabs/ket/internal/catalog"
	"github.com/rakunlabs/ket/internal/hub"
	"github.com/rakunlabs/ket/internal/parts"
	"github.com/rakunlabs/ket/internal/store"
)

// Scope is who calls a tool. The agent works inside one project; MCP
// clients name the project in each call.
type Scope int

const (
	ScopeMCP Scope = iota
	ScopeAgent
)

// Tool is one callable tool with its JSON schema.
type Tool struct {
	Name        string
	Description string
	Schema      json.RawMessage
	// ReadOnly tools never change a document.
	ReadOnly bool
}

// Image is a PNG (or other) image a tool returns, e.g. a render.
type Image struct {
	MIME string
	Data []byte
}

// Result is a tool's answer. Text is what the model reads.
type Result struct {
	Text    string
	Images  []Image
	IsError bool
}

// Call is the context of one tool call.
type Call struct {
	// ProjectID is set by the agent; MCP calls resolve it from arguments.
	ProjectID string
	// BranchID is the branch to work on; empty = main.
	BranchID string
	Author   string
}

type Tools struct {
	cat   *catalog.Catalog
	hub   *hub.Hub
	store *store.Store

	// access checks project permissions; nil allows everything.
	access *access.Checker

	// proposals maps an MCP session to the proposal branch it works on.
	mu        sync.Mutex
	proposals map[string]proposal

	// tickets are the upload links upload_asset hands out.
	tickets *parts.Tickets
	// baseURL is how clients reach this server, for upload links.
	baseURL func(ctx context.Context) string
}

// SetUploads lets upload_asset hand out upload links: the server's PUT
// endpoint takes the tickets, baseURL is the server's address as clients see it.
func (t *Tools) SetUploads(tickets *parts.Tickets, baseURL func(ctx context.Context) string) {
	t.tickets = tickets
	t.baseURL = baseURL
}

func NewTools(cat *catalog.Catalog, h *hub.Hub, st *store.Store) *Tools {
	return &Tools{cat: cat, hub: h, store: st, proposals: map[string]proposal{}}
}

// proposalTTL forgets the proposal of an MCP session that has not called
// anything for this long (sessions end without telling the server).
const proposalTTL = 24 * time.Hour

type proposal struct {
	branch string
	used   time.Time
}

func (t *Tools) startProposal(author, branch string) {
	t.mu.Lock()
	defer t.mu.Unlock()

	now := time.Now()
	for a, p := range t.proposals {
		if now.Sub(p.used) > proposalTTL {
			delete(t.proposals, a)
		}
	}
	t.proposals[author] = proposal{branch: branch, used: now}
}

// proposalOf is the branch the author works on, "" for main.
func (t *Tools) proposalOf(author string) string {
	t.mu.Lock()
	defer t.mu.Unlock()

	p, ok := t.proposals[author]
	if !ok {
		return ""
	}
	if time.Since(p.used) > proposalTTL {
		delete(t.proposals, author)
		return ""
	}
	p.used = time.Now()
	t.proposals[author] = p

	return p.branch
}

func (t *Tools) endProposal(author string) {
	t.mu.Lock()
	delete(t.proposals, author)
	t.mu.Unlock()
}

// SetAccess turns on per-project permission checks (with accounts).
func (t *Tools) SetAccess(a *access.Checker) { t.access = a }

// need checks the caller's access to a project for a tool.
func (t *Tools) need(ctx context.Context, p *store.Project, readOnly bool) (*store.Project, error) {
	if t.access == nil {
		return p, nil
	}
	level := access.Editor
	if readOnly {
		level = access.Viewer
	}

	return t.access.Need(ctx, p, level)
}

func (t *Tools) readOnly(name string) bool {
	if name == toolListAssets {
		return true
	}
	if c, ok := t.cat.Get(name); ok {
		return c.Kind == catalog.KindQuery
	}

	return false
}

func (t *Tools) Guide() string { return t.cat.Guide }

const projectProp = "project"

// server-side tools, answered without a browser.
const (
	toolListProjects  = "list_projects"
	toolCreateProject = "create_project"
	toolOpenProject   = "open_project"
	toolCloseProject  = "close_project"
	toolReload        = "reload_ui"
	toolUndo          = "undo"
	toolRedo          = "redo"
	toolPropose       = "start_proposal"
	toolFinish        = "finish_proposal"
	toolListAssets    = "list_assets"
	toolUploadAsset   = "upload_asset"
	toolListTemplates = "list_templates"
)

// List returns the tools for a scope.
func (t *Tools) List(scope Scope) []Tool {
	var out []Tool

	if scope == ScopeMCP {
		out = append(out,
			Tool{
				Name:        toolListProjects,
				Description: "List projects with their id, name and whether a browser has them open (commands need the project open in Ket in a browser, because the geometry kernel runs there; open_project opens one in a tab).",
				Schema:      json.RawMessage(`{"type":"object","properties":{}}`),
				ReadOnly:    true,
			},
			Tool{
				Name:        toolCreateProject,
				Description: "Create a new project, empty or from a server template (list_templates), and open it in a tab of the user's Ket window, so modelling commands can run on it right away.",
				Schema:      json.RawMessage(`{"type":"object","properties":{"name":{"type":"string"},"description":{"type":"string"},"template":{"type":"string","description":"Start from this template (id or name, see list_templates)"},"activate":{"type":"boolean","description":"Switch the user's window to the new tab (default true)."}},"required":["name"]}`),
			},
			Tool{
				Name:        toolOpenProject,
				Description: "Open a project in a tab of the user's Ket window (several projects can be open side by side, one tab each). Commands need the project open in a browser; this waits until the tab is ready. Commands on a closed project open it in a background tab by themselves.",
				Schema:      json.RawMessage(`{"type":"object","properties":{"project":{"type":"string","description":"Project id or name."},"activate":{"type":"boolean","description":"Switch the user's window to the tab (default true). Use false to work in the background."}},"required":["project"]}`),
				ReadOnly:    true,
			},
			Tool{
				Name:        toolCloseProject,
				Description: "Close the project's tab in the user's Ket windows when you are done with it. The design is saved; nothing is lost.",
				Schema:      json.RawMessage(`{"type":"object","properties":{"project":{"type":"string","description":"Project id or name."}},"required":["project"]}`),
				ReadOnly:    true,
			},
			Tool{
				Name:        toolListTemplates,
				Description: "List the server's templates (starting points for create_project template) and blocks (pieces to put into a design: insert_block with block: <name>), with their descriptions.",
				Schema:      json.RawMessage(`{"type":"object","properties":{"kind":{"type":"string","enum":["template","block"]}}}`),
				ReadOnly:    true,
			},
			Tool{
				Name:        toolReload,
				Description: "Reload the user's Ket windows so they load the UI this server serves (after the UI was rebuilt, or when a command answers \"unknown command ... older build\"). Waits until the open projects are connected again; designs are saved, nothing is lost. A UI built into the binary only changes when the server restarts; with server.ui_dir set, a rebuild is picked up at once.",
				Schema:      json.RawMessage(`{"type":"object","properties":{}}`),
				ReadOnly:    true,
			},
		)
	}

	if scope == ScopeMCP {
		out = append(out,
			Tool{
				Name:        toolPropose,
				Description: "Work on a proposal instead of the design itself: your following changes go to a new branch that the user reviews in Ket and accepts or rejects. Use it for larger changes or when the user asks for options. The open browser follows the proposal.",
				Schema:      t.schema(json.RawMessage(`{"type":"object","properties":{"name":{"type":"string","description":"Short name, e.g. \"thinner walls\""}}}`), scope),
			},
			Tool{
				Name:        toolFinish,
				Description: "Stop working on the proposal: later changes go to the design again. The proposal stays for the user to accept or reject in Ket.",
				Schema:      json.RawMessage(`{"type":"object","properties":{}}`),
			},
		)
	}

	out = append(out,
		Tool{
			Name:        toolListAssets,
			Description: "List the model files uploaded to the project (STL, 3MF, STEP, with the Import model button in Ket) with the url to give import, and for a 3MF its objects (import one with url#<id>).",
			Schema:      t.schema(json.RawMessage(`{"type":"object","properties":{}}`), scope),
			ReadOnly:    true,
		},
		Tool{
			Name:        toolUploadAsset,
			Description: t.uploadDescription(),
			Schema:      t.schema(json.RawMessage(`{"type":"object","properties":{"name":{"type":"string","description":"File name with extension: .stl, .3mf, .step or .stp"},"data_base64":{"type":"string","description":"The file's content, base64, for small files (a few MB). Leave it out to get an upload link instead."}},"required":["name"]}`), scope),
		},
		Tool{
			Name:        toolUndo,
			Description: "Undo the last change of the project (any author).",
			Schema:      t.schema(json.RawMessage(`{"type":"object","properties":{}}`), scope),
		},
		Tool{
			Name:        toolRedo,
			Description: "Redo the last undone change of the project.",
			Schema:      t.schema(json.RawMessage(`{"type":"object","properties":{}}`), scope),
		},
	)

	for _, c := range t.cat.Commands {
		schema := t.schema(c.Schema, scope)
		if c.Name == "insert_block" {
			schema = withServerBlock(schema)
		}
		out = append(out, Tool{
			Name:        c.Name,
			Description: describe(c),
			Schema:      schema,
			ReadOnly:    c.Kind == catalog.KindQuery,
		})
	}

	return out
}

// withServerBlock lets insert_block name a server block instead of carrying its text.
func withServerBlock(raw json.RawMessage) json.RawMessage {
	var m map[string]any
	if json.Unmarshal(raw, &m) != nil {
		return raw
	}
	props, _ := m["properties"].(map[string]any)
	if props == nil {
		return raw
	}
	props["block"] = map[string]any{"type": "string", "description": "A server block by name (list_templates kind block), instead of data"}
	if req, ok := m["required"].([]any); ok {
		keep := []any{}
		for _, r := range req {
			if r != "data" {
				keep = append(keep, r)
			}
		}
		m["required"] = keep
	}
	b, err := json.Marshal(m)
	if err != nil {
		return raw
	}

	return b
}

func describe(c catalog.Command) string {
	if len(c.Examples) == 0 {
		return c.Description
	}

	var b strings.Builder
	b.WriteString(c.Description)
	b.WriteString("\n\nExamples:")
	for _, ex := range c.Examples {
		e, _ := json.Marshal(ex)
		b.WriteString("\n")
		b.Write(e)
	}

	return b.String()
}

// schema adds the project argument for MCP callers.
func (t *Tools) schema(raw json.RawMessage, scope Scope) json.RawMessage {
	if scope != ScopeMCP {
		return raw
	}

	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil {
		return raw
	}
	props, _ := m["properties"].(map[string]any)
	if props == nil {
		props = map[string]any{}
	}
	props[projectProp] = map[string]any{
		"type":        "string",
		"description": "Project id or name. Optional when exactly one project is open in a browser.",
	}
	m["properties"] = props
	delete(m, "$schema")

	b, err := json.Marshal(m)
	if err != nil {
		return raw
	}

	return b
}

// Call runs a tool. Failures the model can act on come back as an error
// Result, not as err.
func (t *Tools) Call(ctx context.Context, name string, args json.RawMessage, call Call) Result {
	res, err := t.call(ctx, name, args, call)
	if err != nil {
		return Result{Text: err.Error(), IsError: true}
	}

	return res
}

func (t *Tools) call(ctx context.Context, name string, args json.RawMessage, call Call) (Result, error) {
	m := map[string]json.RawMessage{}
	if len(args) > 0 && string(args) != "null" {
		if err := json.Unmarshal(args, &m); err != nil {
			return Result{}, fmt.Errorf("arguments must be a JSON object: %v", err)
		}
	}

	switch name {
	case toolFindCommands:
		return t.findCommands(args)
	case toolRunCommand:
		return t.runCommand(ctx, args, call)
	case toolListProjects:
		return t.listProjects(ctx)
	case toolCreateProject:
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
		if _, err := t.hub.OpenProject(ctx, t.subject(ctx), p, in.Activate == nil || *in.Activate); err != nil {
			out["note"] = "Created, but not opened: " + err.Error()
		} else {
			out["note"] = "Created and open in a tab of the user's Ket window; modelling commands can run now."
		}
		return jsonResult(out)
	case toolListTemplates:
		var in struct {
			Kind string `json:"kind"`
		}
		if err := decodeArgs(args, &in); err != nil {
			return Result{}, err
		}
		list, err := t.store.ListTemplates(ctx, in.Kind)
		if err != nil {
			return Result{}, err
		}
		return jsonResult(list)
	case toolOpenProject, toolCloseProject:
		return t.openClose(ctx, name, args)
	case toolReload:
		return t.reload(ctx)
	}

	if name == toolFinish {
		t.endProposal(call.Author)
		return Result{Text: "Back on the design. The proposal waits for the user in Ket."}, nil
	}

	p, err := t.project(ctx, m, call)
	if err != nil {
		return Result{}, err
	}
	if p, err = t.need(ctx, p, t.readOnly(name)); err != nil {
		return Result{}, err
	}
	delete(m, projectProp)

	// MCP sessions in proposal mode work on their branch.
	if call.BranchID == "" {
		call.BranchID = t.proposalOf(call.Author)
		if call.BranchID != "" {
			if br, err := t.store.GetBranch(ctx, call.BranchID); err != nil || br.ProjectID != p.ID {
				// Accepted, rejected or another project: back to main.
				t.endProposal(call.Author)
				call.BranchID = ""
			}
		}
	}

	if name == toolPropose {
		var in struct {
			Name string `json:"name"`
		}
		if err := decodeArgs(args, &in); err != nil {
			return Result{}, err
		}
		label := strings.TrimSpace(in.Name)
		if label == "" {
			label = "proposal"
		}
		b, err := t.store.CreateBranch(ctx, p.MainBranch, fmt.Sprintf("%s-%d", label, time.Now().Unix()))
		if err != nil {
			return Result{}, err
		}
		t.startProposal(call.Author, b.ID)
		t.hub.Notify(ctx, p.ID, map[string]any{"t": "branch", "event": "proposed", "branch": b.ID, "name": b.Name})
		return jsonResult(map[string]any{"branch": b.Name, "note": "Your changes now go to this proposal. The user's browser switches to it; call finish_proposal when done."})
	}

	// insert_block with a server block by name: the block's text goes into the op.
	if name == "insert_block" {
		var b string
		raw, has := m["block"]
		delete(m, "block")
		if has && json.Unmarshal(raw, &b) == nil && b != "" {
			if d, ok := m["data"]; ok && string(d) != "null" {
				return Result{}, errors.New("give block (a server block by name) or data (a .ket file text), not both")
			}
			tpl, err := t.store.GetTemplate(ctx, "block", b)
			if err != nil {
				return Result{}, fmt.Errorf("no block %q; list_templates kind block shows them", b)
			}
			m["data"], _ = json.Marshal(tpl.Data)
		}
	}

	switch name {
	case toolListAssets:
		return t.listAssets(ctx, p)
	case toolUploadAsset:
		return t.uploadAsset(ctx, p, args)
	case toolUndo, toolRedo:
		var st store.BranchState
		if name == toolUndo {
			st, err = t.hub.Undo(ctx, p, call.BranchID)
		} else {
			st, err = t.hub.Redo(ctx, p, call.BranchID)
		}
		if err != nil {
			return Result{}, err
		}
		return jsonResult(map[string]any{"ok": true, "head": st.Head, "redo_available": st.Top > st.Head})
	}

	if _, ok := t.cat.Get(name); !ok {
		return Result{}, fmt.Errorf("unknown tool %q", name)
	}

	clean, err := json.Marshal(m)
	if err != nil {
		return Result{}, err
	}

	t.hub.Activity(ctx, p.ID, call.Author, name)

	out, err := t.hub.Call(ctx, p, call.BranchID, name, clean, call.Author)
	if errors.Is(err, hub.ErrNoSession) && call.ProjectID == "" {
		// An MCP client named a closed project: open it in a background tab
		// of the user's window and run the command there.
		if _, oerr := t.hub.OpenProject(ctx, t.subject(ctx), p, false); oerr == nil {
			out, err = t.hub.Call(ctx, p, call.BranchID, name, clean, call.Author)
		}
	}
	if err != nil {
		var cmdErr *hub.CommandError
		if errors.As(err, &cmdErr) {
			res := Result{IsError: true, Text: cmdErr.Message}
			if len(cmdErr.Detail) > 0 && string(cmdErr.Detail) != "null" {
				detail := toResult(cmdErr.Detail)
				res.Images = detail.Images
				res.Text = strings.TrimSpace(cmdErr.Message + "\n" + detail.Text)
			}
			return res, nil
		}
		return Result{}, err
	}

	return toResult(out), nil
}

func (t *Tools) project(ctx context.Context, m map[string]json.RawMessage, call Call) (*store.Project, error) {
	if call.ProjectID != "" {
		return t.store.GetProject(ctx, call.ProjectID)
	}

	var ref string
	if raw, ok := m[projectProp]; ok {
		_ = json.Unmarshal(raw, &ref)
	}
	if ref != "" {
		return t.findProject(ctx, ref)
	}

	list := t.store.ListProjects
	if t.access != nil {
		list = t.access.Visible
	}
	projects, err := list(ctx)
	if err != nil {
		return nil, err
	}
	var open []*store.Project
	for _, p := range projects {
		if t.hub.Sessions(p.ID) > 0 {
			open = append(open, p)
		}
	}
	switch len(open) {
	case 1:
		return open[0], nil
	case 0:
		return nil, errors.New("no project is open in a browser; pass project (see list_projects) or call open_project")
	default:
		names := make([]string, 0, len(open))
		for _, p := range open {
			names = append(names, fmt.Sprintf("%q (%s)", p.Name, p.ID))
		}
		slices.Sort(names)
		return nil, fmt.Errorf("several projects are open, pass project: one of %s", strings.Join(names, ", "))
	}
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

func (t *Tools) openClose(ctx context.Context, name string, args json.RawMessage) (Result, error) {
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
		if err := t.hub.CloseProject(ctx, t.subject(ctx), p.ID); err != nil {
			return Result{}, err
		}
		return jsonResult(map[string]any{"ok": true, "project": p.Name, "note": "The tab is closed; the design is saved."})
	}

	was, err := t.hub.OpenProject(ctx, t.subject(ctx), p, in.Activate == nil || *in.Activate)
	if err != nil {
		return Result{}, err
	}
	note := "Opened in a new tab; commands can run on it now."
	if was {
		note = "Already open in a browser; commands can run on it now."
	}

	return jsonResult(map[string]any{"ok": true, "id": p.ID, "project": p.Name, "note": note})
}

// reload reloads the user's windows and waits until the projects that were
// open have a connected tab again (or a timeout).
func (t *Tools) reload(ctx context.Context) (Result, error) {
	list := t.store.ListProjects
	if t.access != nil {
		list = t.access.Visible
	}
	projects, err := list(ctx)
	if err != nil {
		return Result{}, err
	}
	var open []*store.Project
	for _, p := range projects {
		if t.hub.Sessions(p.ID) > 0 {
			open = append(open, p)
		}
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

func (t *Tools) uploadDescription() string {
	return "Upload a model file (STL, 3MF, STEP) to the project, as the Import model button in Ket does, and get the url to give import (for a 3MF also its objects: import url#<id>). " +
		"For a file of any size: call with name only; the answer has an upload link and a curl command that sends the file over plain HTTP (PUT, once, within " + parts.UploadTTL.String() + "), and its response has the url and objects. " +
		"For a small file you can pass data_base64 with the content instead. Without a shell or HTTP client, ask the user to upload with the Import model button."
}

// uploadAsset stores a small file from its content, or opens an upload link for one file.
func (t *Tools) uploadAsset(ctx context.Context, p *store.Project, args json.RawMessage) (Result, error) {
	var in struct {
		Name       string `json:"name"`
		DataBase64 string `json:"data_base64"`
	}
	if err := decodeArgs(args, &in); err != nil {
		return Result{}, err
	}
	name, err := parts.CleanUploadName(in.Name)
	if err != nil {
		return Result{}, err
	}

	if in.DataBase64 == "" {
		if t.tickets == nil || t.baseURL == nil {
			return Result{}, errors.New("upload links are not available here; send data_base64, or ask the user to upload with the Import model button")
		}
		token, tk, err := t.tickets.Issue(ctx, p.ID, name, t.subject(ctx))
		if err != nil {
			return Result{}, err
		}
		link := t.baseURL(ctx) + "/api/v1/uploads/" + token
		return jsonResult(map[string]any{
			"upload_url": link,
			"method":     "PUT",
			"expires":    tk.Expires.UTC().Format(time.RFC3339),
			"max_bytes":  parts.MaxUpload,
			"curl":       "curl -sS --fail-with-body -T " + shellQuote("<path to "+name+">") + " " + shellQuote(link),
			"note":       "Send the file's bytes as the request body, once. The JSON response has the url for import (and a 3MF's objects); list_assets shows it too.",
		})
	}

	if base64.StdEncoding.DecodedLen(len(in.DataBase64)) > parts.MaxUpload+2 {
		return Result{}, fmt.Errorf("data_base64 is larger than %d MB; call upload_asset with name only and send the file to the upload link", parts.MaxUpload>>20)
	}
	data, err := base64.StdEncoding.DecodeString(strings.TrimSpace(in.DataBase64))
	if err != nil {
		return Result{}, fmt.Errorf("data_base64 is not valid base64: %v", err)
	}
	out, err := parts.StoreUpload(ctx, t.store, p.ID, name, data, t.subject(ctx))
	if err != nil {
		return Result{}, err
	}

	return jsonResult(out)
}

func shellQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

func (t *Tools) listAssets(ctx context.Context, p *store.Project) (Result, error) {
	list, err := t.store.Uploads(ctx, p.ID)
	if err != nil {
		return Result{}, err
	}
	if len(list) == 0 {
		return Result{Text: "No files are uploaded to this project. Upload one with upload_asset, or the user uploads with the Import model button in Ket; import can also take https URLs of open model libraries."}, nil
	}
	out := make([]map[string]any, 0, len(list))
	for i := range list {
		out = append(out, parts.UploadView(&list[i]))
	}

	return jsonResult(out)
}

func (t *Tools) listProjects(ctx context.Context) (Result, error) {
	list := t.store.ListProjects
	if t.access != nil {
		list = t.access.Visible
	}
	projects, err := list(ctx)
	if err != nil {
		return Result{}, err
	}

	type item struct {
		ID      string `json:"id"`
		Name    string `json:"name"`
		Open    bool   `json:"open_in_browser"`
		Changes int64  `json:"changes"`
		Access  string `json:"access,omitempty"`
	}
	out := make([]item, 0, len(projects))
	for _, p := range projects {
		out = append(out, item{ID: p.ID, Name: p.Name, Open: t.hub.Sessions(p.ID) > 0, Changes: p.Head, Access: p.Access})
	}

	return jsonResult(out)
}

func jsonResult(v any) (Result, error) {
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return Result{}, err
	}

	return Result{Text: string(b)}, nil
}

// toResult converts a browser answer to a Result. Images come as
// {"images":[{"mime":"image/png","data":"<base64>"}]} and are lifted out of
// the text so the model gets them as real images.
func toResult(raw json.RawMessage) Result {
	if len(raw) == 0 || string(raw) == "null" {
		return Result{Text: "ok"}
	}

	var m map[string]json.RawMessage
	if err := json.Unmarshal(raw, &m); err != nil {
		return Result{Text: string(raw)}
	}

	var res Result
	if imgs, ok := m["images"]; ok {
		var list []struct {
			MIME string `json:"mime"`
			Data string `json:"data"`
		}
		if err := json.Unmarshal(imgs, &list); err == nil {
			for _, img := range list {
				data, err := base64.StdEncoding.DecodeString(img.Data)
				if err != nil {
					continue
				}
				res.Images = append(res.Images, Image{MIME: img.MIME, Data: data})
			}
			delete(m, "images")
		}
	}

	if text, ok := m["text"]; ok && len(m) == 1 {
		var s string
		if json.Unmarshal(text, &s) == nil {
			res.Text = s
			return res
		}
	}

	b, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		res.Text = string(raw)
		return res
	}
	res.Text = string(b)

	return res
}
