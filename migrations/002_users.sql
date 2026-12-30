CREATE TABLE users (
  name TEXT PRIMARY KEY CHECK (name ~ '^[A-Za-z0-9_.-]{2,40}$'),
  role TEXT NOT NULL CHECK (role IN ('admin', 'operator', 'viewer')),
  password_hash TEXT NOT NULL CHECK (password_hash ~ '^[0-9a-f]{32}\$[0-9a-f]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
