-- Working together on one project: notes people and agents leave for each
-- other (optionally on named objects, or to one of them), and claims, short
-- leases on objects so two agents do not change the same thing at once.
CREATE TABLE IF NOT EXISTS project_notes (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id  UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    author      TEXT NOT NULL,
    -- name is how the author was shown when writing (an agent's set_status name).
    name        TEXT NOT NULL DEFAULT '',
    text        TEXT NOT NULL,
    -- objects: feature, sketch, parameter, component or net names it is about.
    objects     JSONB NOT NULL DEFAULT '[]',
    -- recipient: an author id or name; empty = everyone.
    recipient   TEXT NOT NULL DEFAULT '',
    reply_to    UUID REFERENCES project_notes(id) ON DELETE CASCADE,
    resolved_by TEXT NOT NULL DEFAULT '',
    resolved_at TIMESTAMPTZ,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS project_notes_project ON project_notes (project_id, created_at);

CREATE TABLE IF NOT EXISTS project_claims (
    project_id  UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    object      TEXT NOT NULL,
    author      TEXT NOT NULL,
    name        TEXT NOT NULL DEFAULT '',
    reason      TEXT NOT NULL DEFAULT '',
    until       TIMESTAMPTZ NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (project_id, object)
);
