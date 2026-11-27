CREATE TABLE IF NOT EXISTS batches (
  batch_id TEXT PRIMARY KEY NOT NULL CHECK (length(batch_id) = 32),
  signals_json TEXT NOT NULL,
  marker TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS batches_expires_at_idx ON batches (expires_at);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY NOT NULL CHECK (length(token) = 64),
  batch_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS sessions_batch_id_idx ON sessions (batch_id);
CREATE INDEX IF NOT EXISTS sessions_expires_at_idx ON sessions (expires_at);
