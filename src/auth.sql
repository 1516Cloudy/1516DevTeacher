CREATE TABLE IF NOT EXISTS teams (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    team INTEGER NOT NULL REFERENCES teams(id),
    name TEXT NOT NULL COLLATE NOCASE UNIQUE,
    admin INTEGER NOT NULL CHECK (admin IN (0, 1)),
    password_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX IF NOT EXISTS users_team ON users(team);
CREATE UNIQUE INDEX IF NOT EXISTS users_one_admin ON users(team) WHERE admin = 1;

-- Only a digest of each bearer credential is stored.
CREATE TABLE IF NOT EXISTS sessions (
    token_hash BLOB PRIMARY KEY NOT NULL,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS invites (
    token_hash BLOB PRIMARY KEY NOT NULL,
    team INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS invites_expiry ON invites(expires_at);
