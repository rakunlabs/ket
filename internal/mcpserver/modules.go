package mcpserver

// Several agents on one machine: agents that share an MCP connection
// (subagents) tell who they are with the agent argument, and each builds a
// module of the plan on a branch of its own, in its own tab with its own
// geometry kernel, so they really work at the same time. A module's names
// are claimed while it is built; finish_module puts the branch's changes on
// the design as one change, checked against the plan there.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/rakunlabs/ket/internal/store"
)

const (
	agentProp       = "agent"
	cmdStartModule  = "start_module"
	cmdFinishModule = "finish_module"
	// moduleBranch prefixes the branch name of a module.
	moduleBranch = "module/"
	// moduleClaim is how long a module stays claimed after its agent's last calls.
	moduleClaim = 30 * time.Minute
	// moduleSeconds is the time finish_module may take to build and check.
	moduleSeconds = 300
)

// planCommands keep the plan, which spans every module: claims do not stop them.
var planCommands = map[string]bool{"set_plan": true, "update_module": true, cmdStartModule: true, cmdFinishModule: true}

var agentName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$`)

// as makes the call one of the named agent of the same MCP session.
func (call Call) as(raw json.RawMessage) (Call, error) {
	var name string
	if err := json.Unmarshal(raw, &name); err != nil || (name != "" && !agentName.MatchString(name)) {
		return call, errors.New(`agent must be a short name of letters, digits, "_", "-" or ".", e.g. "motor-builder"`)
	}
	if name == "" || call.Agent != "" {
		return call, nil
	}
	call.Session, call.Agent = call.Author, name
	id, user, signedIn := strings.Cut(call.Author, "@")
	call.Author = id + "/" + name
	if signedIn {
		call.Author += "@" + user
	}

	return call, nil
}

// withAgent adds the agent argument to a tool's schema.
func withAgent(raw json.RawMessage) json.RawMessage {
	var m map[string]any
	if json.Unmarshal(raw, &m) != nil {
		return raw
	}
	props, _ := m["properties"].(map[string]any)
	if props == nil {
		props = map[string]any{}
	}
	props[agentProp] = map[string]any{"type": "string", "description": "Your own name, when several agents share this connection (subagents): the same on every call"}
	m["properties"] = props
	b, err := json.Marshal(m)
	if err != nil {
		return raw
	}

	return b
}

// claimCovers tells whether a claim on object holds for name: the object
// itself, or for "motor_*" the module motor and everything named after it.
func claimCovers(object, name string) bool {
	if base, ok := strings.CutSuffix(object, "_*"); ok {
		return name == base || strings.HasPrefix(name, base+"_")
	}

	return object == name
}

func sameUser(a, b string) bool {
	_, ua, _ := strings.Cut(a, "@")
	_, ub, _ := strings.Cut(b, "@")

	return ua == ub
}

func (t *Tools) claimModule(ctx context.Context, p *store.Project, module, name string, call Call) error {
	object := []string{module + "_*"}
	reason := "builds module " + module
	held, err := t.store.ClaimObjects(ctx, p.ID, call.Author, name, reason, object, moduleClaim)
	if err != nil {
		return err
	}
	// The same agent after its connection was made anew.
	if len(held) > 0 && call.Agent != "" && held[0].Name == name && sameUser(held[0].Author, call.Author) {
		if _, err := t.store.ReleaseClaims(ctx, p.ID, held[0].Author, object, false); err != nil {
			return err
		}
		if held, err = t.store.ClaimObjects(ctx, p.ID, call.Author, name, reason, object, moduleClaim); err != nil {
			return err
		}
	}
	if len(held) > 0 {
		return fmt.Errorf("module %s is being built: %s; take another module (get_plan lists them)", module, describeClaims(held))
	}
	t.hub.ClaimsChanged(ctx, p.ID)

	return nil
}

func (t *Tools) releaseModule(ctx context.Context, p *store.Project, module string, call Call) {
	_, _ = t.store.ReleaseClaims(ctx, p.ID, call.Author, []string{module + "_*"}, false)
	t.hub.ClaimsChanged(ctx, p.ID)
}

func (t *Tools) renewModule(ctx context.Context, p *store.Project, module string, call Call) {
	_, _ = t.store.ClaimObjects(ctx, p.ID, call.Author, t.hub.AgentName(p.ID, call.Author), "builds module "+module, []string{module + "_*"}, moduleClaim)
}

func (t *Tools) moduleBranchOf(ctx context.Context, p *store.Project, module string) (*store.Branch, error) {
	branches, err := t.store.Branches(ctx, p.ID)
	if err != nil {
		return nil, err
	}
	i := slices.IndexFunc(branches, func(b *store.Branch) bool { return b.ParentID != nil && b.Name == moduleBranch+module })
	if i < 0 {
		return nil, nil
	}

	return branches[i], nil
}

func moduleArg(m map[string]json.RawMessage) (string, error) {
	var module string
	if err := json.Unmarshal(m["module"], &module); err != nil || strings.TrimSpace(module) == "" {
		return "", errors.New("give module: the name of a module of the plan (get_plan lists them)")
	}

	return module, nil
}

// startModule claims a module, marks it on the design and puts the agent on
// the module's branch (the one there is, when its work goes on).
func (t *Tools) startModule(ctx context.Context, p *store.Project, m map[string]json.RawMessage, call Call) (Result, error) {
	module, err := moduleArg(m)
	if err != nil {
		return Result{}, err
	}
	if now, _ := t.moduleWork(call.Author); now != "" && now != module {
		return Result{}, fmt.Errorf("you are building module %s; finish it first (finish_module). Subagents that share a connection must each pass their own agent name", now)
	}
	main := call
	main.BranchID = p.MainBranch
	me := t.hub.TouchAgent(ctx, p.ID, main.agentInfo(""), cmdStartModule)
	if err := t.claimModule(ctx, p, module, me.Name, call); err != nil {
		return Result{}, err
	}

	args, _ := json.Marshal(map[string]string{"module": module, "owner": me.Name})
	if _, err := t.runCommandOn(ctx, p, cmdStartModule, args, main, nil); err != nil {
		t.releaseModule(ctx, p, module, call)
		return Result{}, err
	}
	brief, err := t.runCommandOn(ctx, p, "get_plan", args, main, nil)
	if err != nil {
		t.releaseModule(ctx, p, module, call)
		return Result{}, err
	}

	b, err := t.moduleBranchOf(ctx, p, module)
	note := "Your changes now go to this module's own branch, in its own tab. Check with check_plan modules: [\"" + module + "\"], then finish_module."
	if err == nil && b != nil {
		note = "This module was started before: you go on with the work on its branch (get_document shows it). " + note
	} else if err == nil {
		b, err = t.store.CreateBranch(ctx, p.MainBranch, moduleBranch+module)
	}
	if err != nil {
		t.releaseModule(ctx, p, module, call)
		return Result{}, err
	}
	t.startProposal(call.Author, b.ID, module)
	t.hub.TouchAgent(ctx, p.ID, call.agentInfo(b.ID), cmdStartModule)
	t.hub.Notify(ctx, p.ID, map[string]any{"t": "branch", "event": "proposed", "branch": b.ID, "name": b.Name, "author": call.Author, "by": me.Name})
	if _, err := t.hub.OpenProject(ctx, t.subject(ctx), p, false, b.ID); err != nil {
		note += " Its tab did not open (" + err.Error() + "); commands wait until it is open."
	}

	return jsonResult(map[string]any{"you": me.Name, "brief": brief, "note": note})
}

// movedMeanwhile are the browser's answers when another change came first.
func movedMeanwhile(err error) bool {
	return isCommandError(err) && (strings.Contains(err.Error(), "the design changed while this operation was being prepared") || strings.Contains(err.Error(), "someone else changed the design meanwhile"))
}

// finishModule puts the module's branch on the design as one checked change.
func (t *Tools) finishModule(ctx context.Context, p *store.Project, m map[string]json.RawMessage, call Call) (Result, error) {
	module, err := moduleArg(m)
	if err != nil {
		return Result{}, err
	}
	if now, _ := t.moduleWork(call.Author); now != "" && now != module {
		return Result{}, fmt.Errorf("you are building module %s, not %s; pass your own agent name when several agents share the connection", now, module)
	}
	claims, err := t.store.Claims(ctx, p.ID)
	if err != nil {
		return Result{}, err
	}
	for _, c := range claims {
		if c.Object == module+"_*" && c.Author != call.Author {
			return Result{}, fmt.Errorf("not finished: %s; only its builder finishes a module", describeClaims([]store.Claim{c}))
		}
	}
	b, err := t.moduleBranchOf(ctx, p, module)
	if err != nil {
		return Result{}, err
	}
	steps := []json.RawMessage{}
	if b != nil {
		ops, err := t.store.Ops(ctx, b.ID, b.BaseSeq, b.HeadSeq)
		if err != nil {
			return Result{}, err
		}
		for _, o := range ops {
			steps = append(steps, o.Op)
		}
	}
	args, err := json.Marshal(map[string]any{"module": module, "force": string(m["force"]) == "true", "steps": steps, "timeout": moduleSeconds})
	if err != nil {
		return Result{}, err
	}
	main := call
	main.BranchID = p.MainBranch
	out, err := t.runCommandOn(ctx, p, cmdFinishModule, args, main, nil)
	// Modules that finish at the same time go in one after the other.
	for range 5 {
		if err == nil || !movedMeanwhile(err) {
			break
		}
		out, err = t.runCommandOn(ctx, p, cmdFinishModule, args, main, nil)
	}
	if err != nil {
		return Result{}, err
	}

	t.endProposal(call.Author)
	if b != nil {
		if err := t.store.DeleteBranch(ctx, b.ID); err != nil && !errors.Is(err, store.ErrNotFound) {
			return Result{}, fmt.Errorf("the module is on the design, but its branch could not be closed: %w", err)
		}
		t.hub.Notify(ctx, p.ID, map[string]any{"t": "branch", "event": "accepted", "branch": b.ID})
	}
	t.releaseModule(ctx, p, module, call)
	t.hub.TouchAgent(ctx, p.ID, call.agentInfo(""), cmdFinishModule)
	res := toResult(out)
	res.Text += "\n\nThe module is on the design and its branch is closed; later calls work on the design."

	return res, nil
}
