package mcpserver

import (
	"time"
)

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
