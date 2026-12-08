package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"
	"time"
)

// Note is a message on a project from a person or an agent to everyone or
// to one of them, optionally about named objects of the design.
type Note struct {
	ID         string     `json:"id"`
	Author     string     `json:"author"`
	Name       string     `json:"name,omitempty"`
	Text       string     `json:"text"`
	Objects    []string   `json:"objects,omitempty"`
	To         string     `json:"to,omitempty"`
	ReplyTo    *string    `json:"reply_to,omitempty"`
	ResolvedBy string     `json:"resolved_by,omitempty"`
	ResolvedAt *time.Time `json:"resolved_at,omitempty"`
	CreatedAt  time.Time  `json:"created_at"`
}

// For tells whether the note is addressed to everyone or to who (an author
// id or a display name).
func (n *Note) For(author, name string) bool {
	return n.To == "" || strings.EqualFold(n.To, author) || (name != "" && strings.EqualFold(n.To, name))
}

const noteSelect = `SELECT id, author, name, text, objects, recipient, reply_to, resolved_by, resolved_at, created_at FROM project_notes`

func scanNote(row interface{ Scan(...any) error }) (*Note, error) {
	var n Note
	var objects []byte
	var reply sql.NullString
	var resolved sql.NullTime
	if err := row.Scan(&n.ID, &n.Author, &n.Name, &n.Text, &objects, &n.To, &reply, &n.ResolvedBy, &resolved, &n.CreatedAt); err != nil {
		return nil, err
	}
	if len(objects) > 0 {
		_ = json.Unmarshal(objects, &n.Objects)
	}
	if reply.Valid {
		n.ReplyTo = &reply.String
	}
	if resolved.Valid {
		n.ResolvedAt = &resolved.Time
	}

	return &n, nil
}

// AddNote stores a note on a project.
func (s *Store) AddNote(ctx context.Context, projectID string, n Note) (*Note, error) {
	if n.Objects == nil {
		n.Objects = []string{}
	}
	objects, err := json.Marshal(n.Objects)
	if err != nil {
		return nil, err
	}
	var reply any
	if n.ReplyTo != nil && *n.ReplyTo != "" {
		var parent string
		if err := s.db.QueryRowContext(ctx, `SELECT project_id FROM project_notes WHERE id = $1`, *n.ReplyTo).Scan(&parent); err != nil || parent != projectID {
			return nil, fmt.Errorf("no note %q on this project to reply to; get_notes lists them; %w", *n.ReplyTo, ErrNotFound)
		}
		reply = *n.ReplyTo
	}

	out, err := scanNote(s.db.QueryRowContext(ctx,
		`INSERT INTO project_notes (project_id, author, name, text, objects, recipient, reply_to)
		VALUES ($1, $2, $3, $4, $5, $6, $7)
		RETURNING id, author, name, text, objects, recipient, reply_to, resolved_by, resolved_at, created_at`,
		projectID, n.Author, n.Name, n.Text, objects, n.To, reply))
	if err != nil {
		return nil, notFound(fmt.Errorf("add note; %w", err), "project "+projectID)
	}

	return out, nil
}

// NoteQuery filters a project's notes.
type NoteQuery struct {
	// After returns only notes written after this time.
	After time.Time
	// Resolved includes resolved notes.
	Resolved bool
	// Limit is the number of newest notes to return (default 50).
	Limit int
}

// Notes returns a project's notes, oldest first (the newest Limit of them).
func (s *Store) Notes(ctx context.Context, projectID string, q NoteQuery) ([]*Note, error) {
	if q.Limit <= 0 || q.Limit > 500 {
		q.Limit = 50
	}
	where := `WHERE project_id = $1 AND created_at > $2`
	if !q.Resolved {
		where += ` AND resolved_at IS NULL`
	}
	rows, err := s.db.QueryContext(ctx,
		`SELECT * FROM (`+noteSelect+` `+where+` ORDER BY created_at DESC LIMIT $3) n ORDER BY created_at`,
		projectID, q.After, q.Limit)
	if err != nil {
		return nil, notFound(fmt.Errorf("list notes; %w", err), "project "+projectID)
	}
	defer rows.Close()

	out := []*Note{}
	for rows.Next() {
		n, err := scanNote(rows)
		if err != nil {
			return nil, fmt.Errorf("scan note; %w", err)
		}
		out = append(out, n)
	}

	return out, rows.Err()
}

// ResolveNote marks a note (and its replies) done.
func (s *Store) ResolveNote(ctx context.Context, projectID, id, by string) (*Note, error) {
	n, err := scanNote(s.db.QueryRowContext(ctx,
		`UPDATE project_notes SET resolved_by = $3, resolved_at = now()
		WHERE project_id = $1 AND id = $2
		RETURNING id, author, name, text, objects, recipient, reply_to, resolved_by, resolved_at, created_at`,
		projectID, id, by))
	if err != nil {
		return nil, notFound(err, "note "+id)
	}
	if _, err := s.db.ExecContext(ctx,
		`UPDATE project_notes SET resolved_by = $3, resolved_at = now() WHERE project_id = $1 AND reply_to = $2 AND resolved_at IS NULL`,
		projectID, id, by); err != nil {
		return nil, fmt.Errorf("resolve replies; %w", err)
	}

	return n, nil
}

// Claim is a short lease on a named object of a design: while it lasts,
// other agents may not change that object.
type Claim struct {
	Object    string    `json:"object"`
	Author    string    `json:"author"`
	Name      string    `json:"name,omitempty"`
	Reason    string    `json:"reason,omitempty"`
	Until     time.Time `json:"until"`
	CreatedAt time.Time `json:"created_at"`
}

// Claims returns a project's unexpired claims.
func (s *Store) Claims(ctx context.Context, projectID string) ([]Claim, error) {
	rows, err := s.db.QueryContext(ctx,
		`SELECT object, author, name, reason, until, created_at FROM project_claims
		WHERE project_id = $1 AND until > now() ORDER BY object`, projectID)
	if err != nil {
		return nil, notFound(fmt.Errorf("list claims; %w", err), "project "+projectID)
	}
	defer rows.Close()

	out := []Claim{}
	for rows.Next() {
		var c Claim
		if err := rows.Scan(&c.Object, &c.Author, &c.Name, &c.Reason, &c.Until, &c.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, c)
	}

	return out, rows.Err()
}

// ClaimObjects claims objects for author until now+ttl, renewing the ones
// author already holds. When another author holds any of them, nothing is
// claimed and their claims are returned.
func (s *Store) ClaimObjects(ctx context.Context, projectID, author, name, reason string, objects []string, ttl time.Duration) ([]Claim, error) {
	var held []Claim
	err := s.tx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `DELETE FROM project_claims WHERE project_id = $1 AND until <= now()`, projectID); err != nil {
			return fmt.Errorf("drop expired claims; %w", err)
		}
		// Serialize claims of one project, so two agents cannot both win.
		var one int
		if err := tx.QueryRowContext(ctx, `SELECT 1 FROM projects WHERE id = $1 FOR UPDATE`, projectID).Scan(&one); err != nil {
			return notFound(err, "project "+projectID)
		}
		for _, o := range objects {
			var c Claim
			err := tx.QueryRowContext(ctx,
				`SELECT object, author, name, reason, until, created_at FROM project_claims WHERE project_id = $1 AND object = $2`,
				projectID, o).Scan(&c.Object, &c.Author, &c.Name, &c.Reason, &c.Until, &c.CreatedAt)
			if err == nil && c.Author != author {
				held = append(held, c)
			} else if err != nil && err != sql.ErrNoRows {
				return err
			}
		}
		if len(held) > 0 {
			return nil
		}
		for _, o := range objects {
			if _, err := tx.ExecContext(ctx,
				`INSERT INTO project_claims (project_id, object, author, name, reason, until)
				VALUES ($1, $2, $3, $4, $5, now() + $6 * interval '1 millisecond')
				ON CONFLICT (project_id, object) DO UPDATE SET name = EXCLUDED.name, reason = EXCLUDED.reason, until = EXCLUDED.until`,
				projectID, o, author, name, reason, ttl.Milliseconds()); err != nil {
				return notFound(fmt.Errorf("claim; %w", err), "project "+projectID)
			}
		}

		return nil
	})

	return held, err
}

// ReleaseClaims ends author's claims on objects (all of them when objects
// is empty). anyone releases whoever holds them (a person overriding).
func (s *Store) ReleaseClaims(ctx context.Context, projectID, author string, objects []string, anyone bool) (int64, error) {
	q := `DELETE FROM project_claims WHERE project_id = $1`
	args := []any{projectID}
	if !anyone {
		args = append(args, author)
		q += fmt.Sprintf(` AND author = $%d`, len(args))
	}
	if len(objects) > 0 {
		list, err := json.Marshal(objects)
		if err != nil {
			return 0, err
		}
		args = append(args, list)
		q += fmt.Sprintf(` AND object IN (SELECT jsonb_array_elements_text($%d::jsonb))`, len(args))
	}
	res, err := s.db.ExecContext(ctx, q, args...)
	if err != nil {
		return 0, fmt.Errorf("release claims; %w", err)
	}

	return res.RowsAffected()
}

// Contributor is one author's share of a branch's changes.
type Contributor struct {
	Author  string    `json:"author"`
	Changes int64     `json:"changes"`
	First   time.Time `json:"first"`
	Last    time.Time `json:"last"`
}

// LastChange is the newest applied change of a branch.
type LastChange struct {
	Seq     int64     `json:"seq"`
	Cmd     string    `json:"cmd"`
	Author  string    `json:"author"`
	Message string    `json:"message,omitempty"`
	At      time.Time `json:"at"`
}

// Activity is who changed a branch and when, for applied changes (1..head).
type Activity struct {
	Revision     int64         `json:"revision"`
	Last         *LastChange   `json:"last_change,omitempty"`
	Contributors []Contributor `json:"contributors"`
}

// BranchActivity sums up who changed a branch: each author's number of
// changes and their first and last, newest author first.
func (s *Store) BranchActivity(ctx context.Context, branchID string) (*Activity, error) {
	st, err := s.BranchState(ctx, branchID)
	if err != nil {
		return nil, err
	}
	out := &Activity{Revision: st.Head, Contributors: []Contributor{}}
	rows, err := s.db.QueryContext(ctx,
		`SELECT author, count(*), min(created_at), max(created_at) FROM ops
		WHERE branch_id = $1 AND seq <= $2 GROUP BY author ORDER BY max(created_at) DESC`, branchID, st.Head)
	if err != nil {
		return nil, fmt.Errorf("activity; %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var c Contributor
		if err := rows.Scan(&c.Author, &c.Changes, &c.First, &c.Last); err != nil {
			return nil, err
		}
		out.Contributors = append(out.Contributors, c)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if st.Head > 0 {
		var l LastChange
		if err := s.db.QueryRowContext(ctx,
			`SELECT seq, COALESCE(op->>'cmd', ''), author, message, created_at FROM ops WHERE branch_id = $1 AND seq = $2`,
			branchID, st.Head).Scan(&l.Seq, &l.Cmd, &l.Author, &l.Message, &l.At); err == nil {
			out.Last = &l
		}
	}

	return out, nil
}

// LastChanges returns the newest applied change of each project's main
// branch, by project id.
func (s *Store) LastChanges(ctx context.Context, projectIDs []string) (map[string]LastChange, error) {
	out := map[string]LastChange{}
	if len(projectIDs) == 0 {
		return out, nil
	}
	ids, err := json.Marshal(projectIDs)
	if err != nil {
		return nil, err
	}
	rows, err := s.db.QueryContext(ctx,
		`SELECT b.project_id, o.seq, COALESCE(o.op->>'cmd', ''), o.author, o.message, o.created_at
		FROM branches b JOIN ops o ON o.branch_id = b.id AND o.seq = b.head_seq
		WHERE b.name = 'main' AND b.project_id::text IN (SELECT jsonb_array_elements_text($1::jsonb))`, ids)
	if err != nil {
		return nil, fmt.Errorf("last changes; %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		var l LastChange
		if err := rows.Scan(&id, &l.Seq, &l.Cmd, &l.Author, &l.Message, &l.At); err != nil {
			return nil, err
		}
		out[id] = l
	}

	return out, rows.Err()
}

// History lists a branch's applied changes newest first, without their
// arguments: who made each one and when. author filters by author id.
func (s *Store) History(ctx context.Context, branchID, author string, before int64, limit int) ([]LastChange, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	st, err := s.BranchState(ctx, branchID)
	if err != nil {
		return nil, err
	}
	if before <= 0 || before > st.Head+1 {
		before = st.Head + 1
	}
	rows, err := s.db.QueryContext(ctx,
		`SELECT seq, COALESCE(op->>'cmd', ''), author, message, created_at FROM ops
		WHERE branch_id = $1 AND seq < $2 AND ($3 = '' OR author = $3) ORDER BY seq DESC LIMIT $4`,
		branchID, before, author, limit)
	if err != nil {
		return nil, fmt.Errorf("history; %w", err)
	}
	defer rows.Close()
	out := []LastChange{}
	for rows.Next() {
		var l LastChange
		if err := rows.Scan(&l.Seq, &l.Cmd, &l.Author, &l.Message, &l.At); err != nil {
			return nil, err
		}
		out = append(out, l)
	}

	return out, rows.Err()
}
