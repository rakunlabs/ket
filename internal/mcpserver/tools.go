// Package mcpserver turns the command catalog into the tools of the MCP
// endpoint, the one way agents work on designs.
package mcpserver

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/rakunlabs/ket/internal/access"
	"github.com/rakunlabs/ket/internal/catalog"
	"github.com/rakunlabs/ket/internal/hub"
	"github.com/rakunlabs/ket/internal/parts"
	"github.com/rakunlabs/ket/internal/store"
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
	// BranchID is the branch to work on; empty = main.
	BranchID string
	Author   string
	// User is the signed-in person the agent works for ("user:ana"):
	// their tab runs its commands, and they may undo its changes.
	User string
	// Client is the MCP client's name, for the agent's default name.
	Client string
	// Agent is the name the caller gave itself (the agent argument), and
	// Session then the author of the connection it shares with others.
	Agent   string
	Session string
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
	// current is the project each MCP session worked on last.
	current map[string]current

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
	return &Tools{cat: cat, hub: h, store: st, proposals: map[string]proposal{}, current: map[string]current{}}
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
	if name == toolListAssets || name == toolPresence || name == toolNotes || name == toolActivity {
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

// List returns every tool.
func (t *Tools) List() []Tool {
	var out []Tool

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
			Description: "Open a project in a tab of the user's Ket window (several projects can be open side by side, one tab each) and make it the project your later calls work on, so they need no project argument. Use it to pick the project the user means yourself; the user does not have to open it, also when Ket only shows its project list. Waits until the tab is ready. Commands on a closed project open it in a background tab by themselves.",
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

	out = append(out, t.collabList()...)

	out = append(out,
		Tool{
			Name:        toolPropose,
			Description: "Work on a proposal instead of the design itself: your following changes go to a new branch that the user reviews in Ket and accepts or rejects. Use it for larger changes, for options, or so several agents can work at once without stepping on each other: each proposal opens in its own tab and the others keep working on the design. Accepting a proposal made on an older design replays it on top of the current one.",
			Schema:      t.schema(json.RawMessage(`{"type":"object","properties":{"name":{"type":"string","description":"Short name, e.g. \"thinner walls\""}}}`)),
		},
		Tool{
			Name:        toolFinish,
			Description: "Stop working on the proposal: later changes go to the design again. The proposal stays for the user to accept or reject in Ket.",
			Schema:      json.RawMessage(`{"type":"object","properties":{}}`),
		},
	)

	out = append(out,
		Tool{
			Name:        toolListAssets,
			Description: "List the model files uploaded to the project (STL, 3MF, STEP, with the Import model button in Ket) with the url to give import, and for a 3MF its objects (import one with url#<id>).",
			Schema:      t.schema(json.RawMessage(`{"type":"object","properties":{}}`)),
			ReadOnly:    true,
		},
		Tool{
			Name:        toolUploadAsset,
			Description: t.uploadDescription(),
			Schema:      t.schema(json.RawMessage(`{"type":"object","properties":{"name":{"type":"string","description":"File name with extension: .stl, .3mf, .step, .stp, .glb, .obj, .ply, or .svg/.dxf for a drawing"},"data_base64":{"type":"string","description":"The file's content, base64, for small files (a few MB). Leave it out to get an upload link instead."}},"required":["name"]}`)),
		},
		Tool{
			Name:        toolUndo,
			Description: "Undo the last change of the project, when it is yours. Refused when the last change is another person's or agent's (it would remove their work): fix your change with a new one instead, or set force: true only when the user asked you to undo it. expect_revision refuses the undo when the design is no longer at that revision.",
			Schema:      t.schema(json.RawMessage(`{"type":"object","properties":{"force":{"type":"boolean"},"expect_revision":{"type":"integer","minimum":0}}}`)),
		},
		Tool{
			Name:        toolRedo,
			Description: "Redo the last undone change of the project, when it is yours (force: true for anyone's, only when the user asks).",
			Schema:      t.schema(json.RawMessage(`{"type":"object","properties":{"force":{"type":"boolean"},"expect_revision":{"type":"integer","minimum":0}}}`)),
		},
	)

	for _, c := range t.cat.Commands {
		schema := t.schema(c.Schema)
		if c.Name == "insert_block" {
			schema = withServerBlock(schema)
		}
		if c.Kind == catalog.KindMutate {
			schema = withExpectRevision(schema)
		}
		out = append(out, Tool{
			Name:        c.Name,
			Description: describe(c),
			Schema:      schema,
			ReadOnly:    c.Kind == catalog.KindQuery,
		})
	}
	for i := range out {
		out[i].Schema = withAgent(out[i].Schema)
	}

	return out
}

// withExpectRevision lets a change name the revision it was based on.
func withExpectRevision(raw json.RawMessage) json.RawMessage {
	var m map[string]any
	if json.Unmarshal(raw, &m) != nil {
		return raw
	}
	props, _ := m["properties"].(map[string]any)
	if props == nil {
		return raw
	}
	props[expectProp] = map[string]any{"type": "integer", "minimum": 0, "description": "Only change the design if it is still at this revision (from get_document or your last change's seq); refused when someone else changed it since. Use it when others work on the project too."}
	b, err := json.Marshal(m)
	if err != nil {
		return raw
	}

	return b
}

const expectProp = "expect_revision"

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

// schema adds the project argument.
func (t *Tools) schema(raw json.RawMessage) json.RawMessage {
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
		"description": "Project id or name. Optional after you chose one (open_project, create_project or project on an earlier call) or when exactly one project is open in a browser.",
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
	if raw, ok := m[agentProp]; ok {
		delete(m, agentProp)
		var err error
		if call, err = call.as(raw); err != nil {
			return Result{}, err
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
		return t.createProject(ctx, args, call)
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
		return t.openClose(ctx, name, args, call.Author)
	case toolReload:
		return t.reload(ctx)
	}

	if name == toolFinish {
		t.endProposal(call.Author)
		return Result{Text: "Back on the design. The proposal waits for the user in Ket (in its own tab)."}, nil
	}

	p, err := t.project(ctx, m, call)
	if err != nil {
		return Result{}, err
	}
	if p, err = t.need(ctx, p, t.readOnly(name)); err != nil {
		return Result{}, err
	}
	delete(m, projectProp)
	var expect *int64
	if raw, ok := m[expectProp]; ok {
		var v int64
		if err := json.Unmarshal(raw, &v); err != nil || v < 0 {
			return Result{}, fmt.Errorf("%s must be a revision number (get_document gives it)", expectProp)
		}
		expect = &v
		delete(m, expectProp)
	}

	// MCP sessions in proposal mode work on their branch.
	if call.BranchID == "" {
		call.BranchID = t.proposalOf(call.Author)
		if call.BranchID != "" {
			if br, err := t.store.GetBranch(ctx, call.BranchID); err != nil || br.ProjectID != p.ID {
				// Accepted, rejected or another project: back to main.
				module, _ := t.moduleWork(call.Author)
				t.endProposal(call.Author)
				call.BranchID = ""
				if module != "" && err != nil {
					return Result{}, fmt.Errorf("your branch of module %s is gone (someone closed it in Ket), so nothing was done; ask before going on, or call start_module to build it again. Later calls work on the design itself", module)
				}
			}
		}
	}

	if name == toolPropose {
		if module, _ := t.moduleWork(call.Author); module != "" {
			return Result{}, fmt.Errorf("you are building module %s on a branch of its own already; finish_module first", module)
		}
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
		t.startProposal(call.Author, b.ID, "")
		t.hub.TouchAgent(ctx, p.ID, call.agentInfo(b.ID), toolPropose)
		t.hub.Notify(ctx, p.ID, map[string]any{"t": "branch", "event": "proposed", "branch": b.ID, "name": b.Name, "author": call.Author, "by": t.hub.AgentName(p.ID, call.Author)})
		note := "Your changes now go to this proposal; it opens in its own tab in Ket, and the others keep working on the design. Call finish_proposal when done."
		if _, err := t.hub.OpenProject(ctx, t.subject(ctx), p, false, b.ID); err != nil {
			note += " The proposal tab did not open (" + err.Error() + "); commands wait until it is open."
		}
		return jsonResult(map[string]any{"branch": b.Name, "note": note})
	}

	if collabTools[name] {
		return t.collab(ctx, name, args, p, call)
	}

	switch name {
	case cmdStartModule:
		return t.startModule(ctx, p, m, call)
	case cmdFinishModule:
		return t.finishModule(ctx, p, m, call)
	}
	if module, renew := t.moduleWork(call.Author); module != "" {
		if renew {
			t.renewModule(ctx, p, module, call)
		}
		// The plan is kept on the design; the branch has it as it was at the start.
		if name == "get_plan" {
			call.BranchID = p.MainBranch
		}
	}

	// insert_block with a server block by name: the block's text goes into the op.
	if name == "insert_block" {
		if err := t.serverBlock(ctx, m); err != nil {
			return Result{}, err
		}
	}

	switch name {
	case toolListAssets:
		return t.listAssets(ctx, p)
	case toolUploadAsset:
		return t.uploadAsset(ctx, p, args)
	case toolUndo, toolRedo:
		var in struct {
			Force bool `json:"force"`
		}
		if err := decodeArgs(args, &in); err != nil {
			return Result{}, err
		}
		opts := store.MoveOptions{Base: expect}
		if !in.Force {
			opts.Author = call.Author
		}
		var st store.BranchState
		if name == toolUndo {
			st, err = t.hub.Undo(ctx, p, call.BranchID, opts)
		} else {
			st, err = t.hub.Redo(ctx, p, call.BranchID, opts)
		}
		if err != nil {
			var ny *store.NotYoursError
			if errors.As(err, &ny) {
				return Result{}, fmt.Errorf("%v. Make a new change that fixes yours instead, or add_note to them; force: true only when the user asked for it", err)
			}
			return Result{}, err
		}
		t.hub.SeenHead(p.ID, call.Author, branchOr(p, call.BranchID), st.Head)
		return jsonResult(map[string]any{"ok": true, "head": st.Head, "redo_available": st.Top > st.Head})
	}

	cmd, ok := t.cat.Get(name)
	if !ok {
		return Result{}, fmt.Errorf("unknown tool %q", name)
	}

	clean, err := json.Marshal(m)
	if err != nil {
		return Result{}, err
	}

	mutate := cmd.Kind == catalog.KindMutate
	// Claims guard the design; a proposal is the agent's own branch.
	if mutate && (call.BranchID == "" || call.BranchID == p.MainBranch) {
		if err := t.checkClaims(ctx, p, call.Author, name, clean); err != nil {
			return Result{}, err
		}
	}

	out, err := t.runCommandOn(ctx, p, name, clean, call, expect)
	if err == nil || isCommandError(err) {
		if extra := t.afterCall(ctx, p, call); extra != "" {
			if err != nil {
				var cmdErr *hub.CommandError
				errors.As(err, &cmdErr)
				cmdErr.Message += extra
			} else {
				res := toResult(out)
				res.Text += extra
				return res, nil
			}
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

// runCommandOn runs a command in the browser tab of the call's branch,
// opening or waking the tab when there is none.
func (t *Tools) runCommandOn(ctx context.Context, p *store.Project, name string, clean json.RawMessage, call Call, expect *int64) (json.RawMessage, error) {
	// Tabs of the design itself are opened without a branch.
	if call.BranchID == p.MainBranch {
		call.BranchID = ""
	}
	t.hub.TouchAgent(ctx, p.ID, call.agentInfo(call.BranchID), name)
	t.hub.Activity(ctx, p.ID, call.Author, name)

	opts := hub.CallOptions{User: call.User}
	if cmd, ok := t.cat.Get(name); ok && cmd.Kind == catalog.KindMutate {
		opts.Expect = expect
	}
	out, err := t.hub.Call(ctx, p, call.BranchID, name, clean, call.Author, opts)
	if errors.Is(err, hub.ErrNoSession) {
		// Nothing has the project (or the agent's proposal) open, or its tab
		// was put to sleep: open or wake it in a background tab of the
		// user's window and run the command there.
		if _, oerr := t.hub.OpenProject(ctx, t.subject(ctx), p, false, call.BranchID); oerr == nil {
			out, err = t.hub.Call(ctx, p, call.BranchID, name, clean, call.Author, opts)
		} else if call.BranchID != "" {
			// No Ket window to open it in: a just-made proposal tab may still connect.
			opts.Wait = true
			out, err = t.hub.Call(ctx, p, call.BranchID, name, clean, call.Author, opts)
		}
	}

	return out, err
}

// OpenProposal opens a new proposal branch in its own background tab of
// the caller's Ket window, so the agent can work on it while the project's
// tab stays on the design.
func (t *Tools) OpenProposal(ctx context.Context, projectID string, b *store.Branch) {
	p, err := t.store.GetProject(ctx, projectID)
	if err != nil {
		return
	}
	_, _ = t.hub.OpenProject(ctx, t.subject(ctx), p, false, b.ID)
}

func isCommandError(err error) bool {
	var cmdErr *hub.CommandError
	return errors.As(err, &cmdErr)
}

// afterCall tells the agent what others did since its last call.
func (t *Tools) afterCall(ctx context.Context, p *store.Project, call Call) string {
	if t.store == nil {
		return ""
	}
	branch := branchOr(p, call.BranchID)
	st, err := t.store.BranchState(ctx, branch)
	if err != nil {
		return ""
	}
	prev := t.hub.SeenHead(p.ID, call.Author, branch, st.Head)

	return t.whileAway(ctx, p, call.Author, call.BranchID, prev, st.Head)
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
