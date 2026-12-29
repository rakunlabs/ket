package store

import (
	"context"
	"crypto/rand"
	"fmt"
	"time"
)

// Link is a project's public link (without its page).
type Link struct {
	Token     string    `json:"token"`
	Revision  int64     `json:"revision"`
	UpdatedAt time.Time `json:"updated_at"`
}

// SaveLink publishes a page for a project; publishing again keeps the token.
func (s *Store) SaveLink(ctx context.Context, projectID string, page []byte, revision int64, by string) (*Link, error) {
	var l Link
	err := s.db.QueryRowContext(ctx,
		`INSERT INTO project_links (project_id, token, page, revision, created_by) VALUES ($1, $2, $3, $4, $5)
		ON CONFLICT (project_id) DO UPDATE SET page = EXCLUDED.page, revision = EXCLUDED.revision, created_by = EXCLUDED.created_by, updated_at = now()
		RETURNING token, revision, updated_at`,
		projectID, rand.Text(), page, revision, by).Scan(&l.Token, &l.Revision, &l.UpdatedAt)
	if err != nil {
		return nil, notFound(fmt.Errorf("save link; %w", err), "project "+projectID)
	}

	return &l, nil
}

// ProjectLink returns a project's public link, ErrNotFound without one.
func (s *Store) ProjectLink(ctx context.Context, projectID string) (*Link, error) {
	var l Link
	if err := s.db.QueryRowContext(ctx, `SELECT token, revision, updated_at FROM project_links WHERE project_id = $1`, projectID).Scan(&l.Token, &l.Revision, &l.UpdatedAt); err != nil {
		return nil, notFound(err, "link of project "+projectID)
	}

	return &l, nil
}

// LinkPage returns the gzipped page behind a token.
func (s *Store) LinkPage(ctx context.Context, token string) ([]byte, error) {
	var page []byte
	if err := s.db.QueryRowContext(ctx, `SELECT page FROM project_links WHERE token = $1`, token).Scan(&page); err != nil {
		return nil, notFound(err, "link")
	}

	return page, nil
}

// DeleteLink ends a project's public link.
func (s *Store) DeleteLink(ctx context.Context, projectID string) error {
	res, err := s.db.ExecContext(ctx, `DELETE FROM project_links WHERE project_id = $1`, projectID)
	if err != nil {
		return notFound(err, "link of project "+projectID)
	}

	return expectRow(res, "link of project "+projectID)
}
