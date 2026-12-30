CREATE TABLE sites (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (LENGTH(name) BETWEEN 1 AND 60),
  area TEXT NOT NULL,
  lat DOUBLE PRECISION NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng DOUBLE PRECISION NOT NULL CHECK (lng BETWEEN -180 AND 180),
  pin TEXT NOT NULL CHECK (pin IN ('surveyed', 'approximate')),
  capacity INTEGER NOT NULL DEFAULT 20 CHECK (capacity > 0),
  crowd_limit INTEGER NOT NULL DEFAULT 25 CHECK (crowd_limit > 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE incidents (
  id UUID PRIMARY KEY,
  ref TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('critical', 'high', 'medium', 'low')),
  site_id TEXT NOT NULL REFERENCES sites(id),
  site_name TEXT NOT NULL,
  lat DOUBLE PRECISION NOT NULL,
  lng DOUBLE PRECISION NOT NULL,
  accuracy_m INTEGER,
  position_source TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('ai', 'scene-check', 'operator')),
  confidence DOUBLE PRECISION CHECK (confidence IS NULL OR (confidence >= 0 AND confidence <= 1)),
  evidence TEXT NOT NULL DEFAULT '',
  suggested TEXT[] NOT NULL DEFAULT '{}',
  status TEXT NOT NULL CHECK (status IN ('new', 'acknowledged', 'dispatched', 'resolved', 'dismissed')),
  escalated BOOLEAN NOT NULL DEFAULT false,
  sightings INTEGER NOT NULL DEFAULT 1 CHECK (sightings > 0),
  has_snapshot BOOLEAN NOT NULL DEFAULT false,
  owner TEXT,
  created_at TIMESTAMPTZ NOT NULL,
  last_seen_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX incidents_site_id_idx ON incidents (site_id);
CREATE INDEX incidents_status_updated_idx ON incidents (status, updated_at DESC);
CREATE INDEX incidents_created_idx ON incidents (created_at DESC);

CREATE TABLE incident_timeline (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  incident_id UUID NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  at TIMESTAMPTZ NOT NULL,
  by_name TEXT NOT NULL,
  action TEXT NOT NULL,
  note TEXT
);
CREATE INDEX incident_timeline_incident_id_idx ON incident_timeline (incident_id, at);

CREATE TABLE incident_dispatches (
  id UUID PRIMARY KEY,
  incident_id UUID NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  at TIMESTAMPTZ NOT NULL,
  by_name TEXT NOT NULL,
  agency TEXT NOT NULL,
  agency_name TEXT NOT NULL,
  state TEXT NOT NULL,
  detail TEXT NOT NULL
);
CREATE INDEX incident_dispatches_incident_id_idx ON incident_dispatches (incident_id);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  user_name TEXT NOT NULL,
  place TEXT NOT NULL,
  district TEXT NOT NULL DEFAULT 'Golaghat',
  started_at TIMESTAMPTZ NOT NULL,
  ended_at TIMESTAMPTZ,
  lang TEXT NOT NULL CHECK (lang IN ('en', 'hi', 'as')),
  lat DOUBLE PRECISION,
  lng DOUBLE PRECISION
);
CREATE INDEX sessions_user_started_idx ON sessions (user_name, started_at DESC);

CREATE TABLE session_transcripts (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  at TIMESTAMPTZ NOT NULL,
  lang TEXT NOT NULL,
  kind TEXT NOT NULL,
  line TEXT NOT NULL
);
CREATE INDEX session_transcripts_session_id_idx ON session_transcripts (session_id);

CREATE TABLE session_wrongs (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  at TIMESTAMPTZ NOT NULL,
  name TEXT NOT NULL,
  marked BOOLEAN NOT NULL
);
CREATE INDEX session_wrongs_session_id_idx ON session_wrongs (session_id);

CREATE TABLE session_samples (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  at TIMESTAMPTZ NOT NULL,
  density DOUBLE PRECISION NOT NULL,
  risk DOUBLE PRECISION NOT NULL,
  vehicles DOUBLE PRECISION NOT NULL,
  people DOUBLE PRECISION NOT NULL,
  helmet_on DOUBLE PRECISION NOT NULL,
  helmet_off DOUBLE PRECISION NOT NULL
);
CREATE INDEX session_samples_session_id_at_idx ON session_samples (session_id, at);

CREATE TABLE inferences (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at TIMESTAMPTZ NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id),
  by_name TEXT NOT NULL,
  metrics JSONB NOT NULL CHECK (jsonb_typeof(metrics) = 'object'),
  detections JSONB NOT NULL CHECK (jsonb_typeof(detections) = 'object'),
  helmet JSONB NOT NULL CHECK (jsonb_typeof(helmet) = 'object')
);
CREATE INDEX inferences_site_at_idx ON inferences (site_id, at DESC);
CREATE INDEX inferences_at_idx ON inferences (at DESC);

CREATE TABLE api_usage (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  provider TEXT NOT NULL CHECK (provider IN ('roboflow', 'gemini', 'openrouter')),
  action TEXT NOT NULL,
  user_name TEXT,
  ok BOOLEAN NOT NULL,
  units INTEGER NOT NULL DEFAULT 1 CHECK (units > 0),
  detail TEXT
);
CREATE INDEX api_usage_provider_at_idx ON api_usage (provider, at DESC);
CREATE INDEX api_usage_at_idx ON api_usage (at DESC);

CREATE TABLE chat_messages (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  user_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content TEXT NOT NULL
);
CREATE INDEX chat_messages_user_at_idx ON chat_messages (user_name, at DESC);

CREATE TABLE chat_proposals (
  id TEXT PRIMARY KEY,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  by_name TEXT NOT NULL,
  incident_id UUID REFERENCES incidents(id) ON DELETE SET NULL,
  ref TEXT NOT NULL,
  title TEXT NOT NULL,
  action TEXT NOT NULL,
  agency TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL CHECK (state IN ('pending', 'approved', 'rejected'))
);
CREATE INDEX chat_proposals_by_state_idx ON chat_proposals (by_name, state);
