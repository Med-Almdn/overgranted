CREATE TABLE IF NOT EXISTS results (
  id INTEGER PRIMARY KEY,
  received_at TEXT NOT NULL DEFAULT (datetime('now')),
  summary TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS results_received_at ON results (received_at);
