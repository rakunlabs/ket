package mcpserver

import (
	"strings"
	"time"
)

// proposalTTL forgets the proposal of an MCP session that has not called
// anything for this long (sessions end without telling the server).
const proposalTTL = 24 * time.Hour

type proposal struct {
	branch string
	used   time.Time
	// module is the module of the plan the branch builds, "" for a proposal.
	module string
	// renewed is when the module's claim was last extended.
	renewed time.Time
}

func (t *Tools) startProposal(author, branch, module string) {
	t.mu.Lock()
	defer t.mu.Unlock()

	now := time.Now()
	for a, p := range t.proposals {
		if now.Sub(p.used) > proposalTTL {
			delete(t.proposals, a)
		}
	}
	t.proposals[author] = proposal{branch: branch, used: now, module: module, renewed: now}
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

// moduleWork is the module the author builds, "" when none; renew tells that
// its claim should be extended now.
func (t *Tools) moduleWork(author string) (module string, renew bool) {
	t.mu.Lock()
	defer t.mu.Unlock()

	p, ok := t.proposals[author]
	if !ok || p.module == "" {
		return "", false
	}
	if time.Since(p.renewed) > moduleClaim/4 {
		p.renewed = time.Now()
		t.proposals[author] = p
		renew = true
	}

	return p.module, renew
}

func (t *Tools) endProposal(author string) {
	t.mu.Lock()
	delete(t.proposals, author)
	t.mu.Unlock()
}

// setCurrent remembers the project an MCP session works on, so its later
// calls need not name it; "" forgets it. Only callers with their own MCP
// session ("mcp:<session>...") are remembered: plain "mcp" is shared.
func (t *Tools) setCurrent(author, projectID string) {
	if !strings.HasPrefix(author, "mcp:") {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()

	now := time.Now()
	for a, c := range t.current {
		if now.Sub(c.used) > proposalTTL {
			delete(t.current, a)
		}
	}
	if projectID == "" {
		delete(t.current, author)
		return
	}
	t.current[author] = current{project: projectID, used: now}
}

// currentOf is the project the session worked on last, "" when none.
func (t *Tools) currentOf(author string) string {
	t.mu.Lock()
	defer t.mu.Unlock()

	c, ok := t.current[author]
	if !ok || time.Since(c.used) > proposalTTL {
		delete(t.current, author)
		return ""
	}
	c.used = time.Now()
	t.current[author] = c

	return c.project
}

type current struct {
	project string
	used    time.Time
}
