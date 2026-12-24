package server

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/rakunlabs/ada"

	"github.com/rakunlabs/ket/internal/access"
	"github.com/rakunlabs/ket/internal/store"
)

// listNotes returns a project's notes (?resolved=true for done ones too).
func (s *Server) listNotes(c *ada.Context) error {
	ctx := c.Request.Context()
	p, err := s.access.Project(ctx, c.Request.PathValue("id"), access.Viewer)
	if err != nil {
		return httpErr(err)
	}
	q := store.NoteQuery{Resolved: c.Request.URL.Query().Get("resolved") == "true", Limit: 200}
	list, err := s.Store.Notes(ctx, p.ID, q)
	if err != nil {
		return httpErr(err)
	}

	return c.SendJSON(list)
}

// addNote writes a note from the signed-in person.
func (s *Server) addNote(c *ada.Context) error {
	ctx := c.Request.Context()
	p, err := s.access.Project(ctx, c.Request.PathValue("id"), access.Editor)
	if err != nil {
		return httpErr(err)
	}
	var in struct {
		Text    string   `json:"text"`
		To      string   `json:"to"`
		Objects []string `json:"objects"`
		ReplyTo string   `json:"reply_to"`
	}
	if err := decodeJSON(c.Request, &in); err != nil {
		return ada.WrapHTTPError(http.StatusBadRequest, err)
	}
	text := strings.TrimSpace(in.Text)
	if text == "" || len(text) > 4000 {
		return ada.NewHTTPError(http.StatusBadRequest, "write a note of 1 to 4000 characters")
	}
	who := author(c.Request)
	n := store.Note{Author: who, Name: strings.TrimPrefix(who, "user:"), Text: text, To: strings.TrimSpace(in.To), Objects: in.Objects}
	if r := strings.TrimSpace(in.ReplyTo); r != "" {
		n.ReplyTo = &r
	}
	out, err := s.Tools.AddNote(ctx, p, n)
	if err != nil {
		return httpErr(err)
	}

	return c.SendJSON(out)
}

func (s *Server) resolveNote(c *ada.Context) error {
	ctx := c.Request.Context()
	p, err := s.access.Project(ctx, c.Request.PathValue("id"), access.Editor)
	if err != nil {
		return httpErr(err)
	}
	n, err := s.Store.ResolveNote(ctx, p.ID, c.Request.PathValue("note"), author(c.Request))
	if err != nil {
		return httpErr(err)
	}
	s.Hub.Notify(ctx, p.ID, map[string]any{"t": "note", "event": "resolved", "note": n})

	return c.SendJSON(n)
}

// activity is who changed a project (or a proposal: ?branch=) and when,
// with the newest changes (?author=, ?before=, ?limit=).
func (s *Server) activity(c *ada.Context) error {
	ctx := c.Request.Context()
	p, err := s.access.Project(ctx, c.Request.PathValue("id"), access.Viewer)
	if err != nil {
		return httpErr(err)
	}
	branch := p.MainBranch
	qs := c.Request.URL.Query()
	if q := qs.Get("branch"); q != "" {
		b, err := s.Store.GetBranch(ctx, q)
		if err != nil || b.ProjectID != p.ID {
			return ada.NewHTTPError(http.StatusNotFound, "no such branch")
		}
		branch = b.ID
	}
	act, err := s.Store.BranchActivity(ctx, branch)
	if err != nil {
		return httpErr(err)
	}
	before, _ := strconv.ParseInt(qs.Get("before"), 10, 64)
	limit, _ := strconv.Atoi(qs.Get("limit"))
	changes, err := s.Store.History(ctx, branch, qs.Get("author"), before, limit)
	if err != nil {
		return httpErr(err)
	}

	return c.SendJSON(map[string]any{"revision": act.Revision, "last_change": act.Last, "contributors": act.Contributors, "changes": changes, "created_at": p.CreatedAt})
}

// releaseClaim lets a person end an agent's claim on an object.
func (s *Server) releaseClaim(c *ada.Context) error {
	ctx := c.Request.Context()
	p, err := s.access.Project(ctx, c.Request.PathValue("id"), access.Editor)
	if err != nil {
		return httpErr(err)
	}
	if _, err := s.Store.ReleaseClaims(ctx, p.ID, "", []string{c.Request.PathValue("object")}, true); err != nil {
		return httpErr(err)
	}
	s.Hub.ClaimsChanged(ctx, p.ID)

	return c.SendNoContent()
}

// rebaseBranch accepts a proposal made on an older design: its changes go
// on top of main's current head. The browser has replayed them on that head
// (parent_head) and found that they still apply.
func (s *Server) rebaseBranch(c *ada.Context) error {
	ctx := c.Request.Context()
	b, err := s.branch(c, access.Editor)
	if err != nil {
		return httpErr(err)
	}
	if b.ParentID == nil {
		return ada.NewHTTPError(http.StatusBadRequest, "main cannot be accepted")
	}
	var in struct {
		ParentHead int64  `json:"parent_head"`
		BranchHead *int64 `json:"branch_head"`
	}
	if err := decodeJSON(c.Request, &in); err != nil {
		return ada.WrapHTTPError(http.StatusBadRequest, err)
	}
	head, err := s.Store.RebaseBranch(ctx, b.ID, in.ParentHead, in.BranchHead)
	if err != nil {
		return httpErr(err)
	}
	s.Hub.Notify(ctx, b.ProjectID, map[string]any{"t": "branch", "event": "accepted", "branch": b.ID, "head": head})

	return c.SendJSON(map[string]any{"head": head})
}

// decodeJSON reads a same-origin JSON body (at most 1 MB).
func decodeJSON(r *http.Request, v any) error {
	if ct := r.Header.Get("Content-Type"); ct != "application/json" && !strings.HasPrefix(ct, "application/json;") {
		return errors.New("send Content-Type: application/json")
	}

	return json.NewDecoder(http.MaxBytesReader(nil, r.Body, 1<<20)).Decode(v)
}
