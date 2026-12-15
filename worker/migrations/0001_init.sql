-- Schema Cloudflare D1 para Nail Studio Pro (zero Google Sheets)
CREATE TABLE IF NOT EXISTS studios (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  profissional TEXT NOT NULL DEFAULT '',
  nome TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tab_rows (
  studio_id TEXT NOT NULL,
  tab_name TEXT NOT NULL,
  row_index INTEGER NOT NULL,
  cells_json TEXT NOT NULL,
  PRIMARY KEY (studio_id, tab_name, row_index)
);

CREATE INDEX IF NOT EXISTS idx_tab_rows_studio_tab ON tab_rows (studio_id, tab_name);

CREATE TABLE IF NOT EXISTS slot_locks (
  lock_key TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);
