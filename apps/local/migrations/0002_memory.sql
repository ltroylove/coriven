-- The memory tables (open-work M-1), rewritten for SQLite from apps/web's
-- supabase/migrations/20260629230000_memory_schema.sql and 20260702000000_add_goal_hierarchy.sql.
-- Single user: no user_id, no row-level security. The conventions are 0001_initial.sql's.

-- People, places and things the owner mentions. A name is unique ignoring case.
CREATE TABLE entities (
  id             TEXT PRIMARY KEY,
  name           TEXT NOT NULL UNIQUE COLLATE NOCASE CHECK (length(trim(name)) > 0),
  type           TEXT NOT NULL DEFAULT 'person'
                 CHECK (type IN ('person', 'place', 'project', 'thing', 'resource')),
  description    TEXT,
  aliases        TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(aliases) AND json_type(aliases) = 'array'),
  last_mentioned TEXT,
  mention_count  INTEGER NOT NULL DEFAULT 0,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

-- Stored memories. embedding is written only through src/db/vectors.ts (M-2). A delete is a
-- tombstone row, as in apps/web: content '__deleted__', source 'tombstone'.
CREATE TABLE memories (
  id            TEXT PRIMARY KEY,
  content       TEXT NOT NULL,
  embedding     BLOB,
  superseded_by TEXT REFERENCES memories (id),
  source        TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

CREATE INDEX memories_superseded_by_idx ON memories (superseded_by) WHERE superseded_by IS NOT NULL;

CREATE TABLE life_areas (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  color      TEXT,
  icon       TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

CREATE TABLE goals (
  id               TEXT PRIMARY KEY,
  life_area_id     TEXT REFERENCES life_areas (id) ON DELETE SET NULL,
  title            TEXT NOT NULL CHECK (length(trim(title)) > 0),
  why_it_matters   TEXT,
  success_metrics  TEXT,
  status           TEXT NOT NULL DEFAULT 'active'
                   CHECK (status IN ('active', 'achieved', 'paused', 'abandoned')),
  confidence       TEXT NOT NULL DEFAULT 'medium'
                   CHECK (confidence IN ('high', 'medium', 'low')),
  momentum         TEXT NOT NULL DEFAULT 'stable'
                   CHECK (momentum IN ('improving', 'stable', 'declining')),
  last_activity_at TEXT,
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

CREATE INDEX goals_status_idx ON goals (status);

CREATE TABLE projects (
  id          TEXT PRIMARY KEY,
  goal_id     TEXT REFERENCES goals (id) ON DELETE SET NULL,
  title       TEXT NOT NULL CHECK (length(trim(title)) > 0),
  description TEXT,
  status      TEXT NOT NULL DEFAULT 'pending'
              CHECK (status IN ('pending', 'in_progress', 'done', 'cancelled')),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

CREATE INDEX projects_goal_id_idx ON projects (goal_id);

-- The owner's preferences and facts: one row only.
CREATE TABLE user_context (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  preferences TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(preferences) AND json_type(preferences) = 'object'),
  facts       TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(facts) AND json_type(facts) = 'object'),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

-- A task may belong to a goal or a project. ADD COLUMN takes a REFERENCES clause because the
-- default is NULL.
ALTER TABLE tasks ADD COLUMN goal_id TEXT REFERENCES goals (id) ON DELETE SET NULL;
ALTER TABLE tasks ADD COLUMN project_id TEXT REFERENCES projects (id) ON DELETE SET NULL;
