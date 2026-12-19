import { DatabaseSync } from "node:sqlite"

// The app's own state on this computer, in one SQLite database in its user data (`state.sqlite`), with Node's own
// SQLite (`node:sqlite`, no native module): the chats with the user's agents (`chats.ts`) and what the agents keep for
// them, their sessions and folders (`agents/manager.ts`). The agents' own transcripts stay theirs, in their own
// storage: a chat keeps what the panel shows and the agent's session id, which carries the agent's side on.
//
// The main process is the only one that opens it, and every read and write is synchronous and short, so no two ever
// overlap. Write-ahead logging, so a crash never leaves half a write. The schema grows by `MIGRATIONS` alone.

/**
 * The schema, one step at a time: each step runs once, in order, in a transaction of its own, and the database's
 * `user_version` is how many have run. Never edit or remove a step once shipped: add one.
 */
export const MIGRATIONS: string[] = [
  // 1. Chats with the user's agents: what the panel shows of each (the editor's chat file, in parts), the agents'
  // sessions for them, and the folders they work in.
  `
  CREATE TABLE chats (
    id TEXT PRIMARY KEY,
    project TEXT NOT NULL,
    agent TEXT,
    title TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX chats_by_project ON chats (project, updated_at);
  CREATE TABLE chat_parts (
    chat TEXT NOT NULL REFERENCES chats (id) ON DELETE CASCADE,
    idx INTEGER NOT NULL,
    content TEXT NOT NULL,
    PRIMARY KEY (chat, idx)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE agent_sessions (
    chat TEXT NOT NULL,
    agent TEXT NOT NULL,
    session TEXT NOT NULL,
    seen INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (chat, agent)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE chat_folders (
    chat TEXT PRIMARY KEY,
    project TEXT NOT NULL,
    name TEXT NOT NULL
  ) STRICT;
  CREATE INDEX chat_folders_by_project ON chat_folders (project);
  `,
]

/**
 * The state database at `file`, brought up to date. One a newer version of the app wrote, or one that can't be opened,
 * is left as it is, and the app keeps its state in memory until it quits instead (`file` is null for that alone).
 */
export function openState(file: string | null): DatabaseSync {
  if (file) {
    try {
      return prepared(new DatabaseSync(file), true)
    } catch (error) {
      console.error(`Couldn't open the app's state in ${file}: chats are kept until the app quits.`, error)
    }
  }
  return prepared(new DatabaseSync(":memory:"), false)
}

function prepared(db: DatabaseSync, onDisk: boolean): DatabaseSync {
  try {
    db.exec("PRAGMA busy_timeout = 5000")
    // Only while the database is empty: turning it on later takes rewriting the whole file.
    const tables = db.prepare("SELECT count(*) AS n FROM sqlite_schema").get() as { n: number }
    if (tables.n === 0) db.exec("PRAGMA auto_vacuum = INCREMENTAL")
    if (onDisk) db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL")
    db.exec("PRAGMA foreign_keys = ON")
    migrate(db)
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

/** Run the steps the database hasn't had. One newer than this app knows is refused, not read wrong. */
export function migrate(db: DatabaseSync, steps = MIGRATIONS) {
  const { user_version: version } = db.prepare("PRAGMA user_version").get() as { user_version: number }
  if (version > steps.length) throw new Error(`It was written by a newer version of the app (schema ${version}; this one knows ${steps.length}).`)
  for (let step = version; step < steps.length; step++) {
    transaction(db, () => {
      db.exec(steps[step])
      db.exec(`PRAGMA user_version = ${step + 1}`)
    })
  }
}

/** `fn` in one transaction: all of its writes, or none of them when it throws. */
export function transaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE")
  try {
    const result = fn()
    db.exec("COMMIT")
    return result
  } catch (error) {
    db.exec("ROLLBACK")
    throw error
  }
}

/** Give the pages deleted rows freed back to the disk. */
export function reclaim(db: DatabaseSync) {
  try {
    db.exec("PRAGMA incremental_vacuum")
  } catch (error) {
    console.error("Couldn't reclaim the app's state's free pages", error)
  }
}
