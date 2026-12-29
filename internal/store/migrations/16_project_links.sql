-- A public link to a design: the offline viewer page as it was published,
-- served to anyone who has the token. One per project.
CREATE TABLE IF NOT EXISTS project_links (
    project_id  UUID PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    token       TEXT NOT NULL UNIQUE,
    -- page is the HTML, gzipped.
    page        BYTEA NOT NULL,
    revision    BIGINT NOT NULL DEFAULT 0,
    created_by  TEXT,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
