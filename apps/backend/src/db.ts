import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  settings TEXT NOT NULL,
  google TEXT,
  block_start INTEGER,
  block_end INTEGER,
  fails INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0,
  practiced INTEGER NOT NULL DEFAULT 0,
  onboarded INTEGER NOT NULL DEFAULT 0,
  urgent_hint INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS devices (
  token TEXT PRIMARY KEY,
  user_id INTEGER,
  code TEXT,
  expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS devices_code ON devices(code);
CREATE INDEX IF NOT EXISTS devices_user ON devices(user_id);
CREATE TABLE IF NOT EXISTS connections (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  can_reply INTEGER NOT NULL,
  active INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS connections_user ON connections(user_id);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  connection_id TEXT NOT NULL,
  chat_id INTEGER NOT NULL,
  tg_id INTEGER NOT NULL,
  contact_id INTEGER NOT NULL,
  contact TEXT NOT NULL,
  text TEXT,
  received INTEGER NOT NULL,
  edited INTEGER,
  status TEXT NOT NULL,
  UNIQUE (connection_id, chat_id, tg_id)
);
CREATE INDEX IF NOT EXISTS messages_user ON messages(user_id, status, received);
CREATE TABLE IF NOT EXISTS replies (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  option TEXT NOT NULL,
  message_id INTEGER,
  booking_id TEXT,
  connection_id TEXT NOT NULL,
  chat_id INTEGER NOT NULL,
  contact_id INTEGER NOT NULL,
  contact TEXT NOT NULL,
  text TEXT NOT NULL,
  slots TEXT NOT NULL,
  created INTEGER NOT NULL,
  state TEXT NOT NULL,
  send_key TEXT,
  tg_id INTEGER,
  sent INTEGER,
  urgent INTEGER
);
CREATE INDEX IF NOT EXISTS replies_user ON replies(user_id, state, sent);
CREATE INDEX IF NOT EXISTS replies_message ON replies(message_id);
CREATE INDEX IF NOT EXISTS replies_booking ON replies(booking_id);
CREATE TABLE IF NOT EXISTS bookings (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  reply_id TEXT NOT NULL UNIQUE,
  event_id TEXT,
  contact TEXT NOT NULL,
  start_at INTEGER NOT NULL,
  end_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS bookings_user ON bookings(user_id, end_at);
CREATE TABLE IF NOT EXISTS notices (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  payload TEXT NOT NULL,
  created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS notices_user ON notices(user_id, created);
CREATE TABLE IF NOT EXISTS manual_busy (
  user_id INTEGER PRIMARY KEY,
  start_at INTEGER NOT NULL,
  end_at INTEGER NOT NULL,
  focus INTEGER NOT NULL DEFAULT 0,
  task_id INTEGER,
  event_id TEXT,
  counted INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  created INTEGER NOT NULL,
  day TEXT,
  note TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS tasks_user ON tasks(user_id, id);
CREATE TABLE IF NOT EXISTS followups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  chat_id INTEGER NOT NULL,
  contact TEXT NOT NULL,
  created INTEGER NOT NULL,
  UNIQUE (user_id, chat_id)
);
CREATE TABLE IF NOT EXISTS focus_days (
  user_id INTEGER NOT NULL,
  day TEXT NOT NULL,
  minutes INTEGER NOT NULL DEFAULT 0,
  sessions INTEGER NOT NULL DEFAULT 0,
  held INTEGER NOT NULL DEFAULT 0,
  stars INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
);
CREATE TABLE IF NOT EXISTS urgent (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  connection_id TEXT NOT NULL,
  chat_id INTEGER NOT NULL,
  contact_id INTEGER NOT NULL,
  contact TEXT NOT NULL,
  reply_id TEXT NOT NULL,
  price INTEGER NOT NULL,
  state TEXT NOT NULL,
  block_end INTEGER NOT NULL,
  valid_until INTEGER,
  paid INTEGER,
  charge TEXT,
  url TEXT NOT NULL,
  created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS urgent_chat ON urgent(user_id, chat_id);
CREATE INDEX IF NOT EXISTS urgent_reply ON urgent(reply_id);
CREATE TABLE IF NOT EXISTS oauth (
  state TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  expires INTEGER NOT NULL
);
`

export type Db = ReturnType<typeof openDb>

export function openDb(path: string) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000; ${SCHEMA}`)
  // An older database lacks these columns, and SQLite has no ADD COLUMN IF NOT EXISTS.
  const has = db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name = ?')
  for (const [table, column, type] of [
    ['manual_busy', 'focus', 'INTEGER NOT NULL DEFAULT 0'],
    ['manual_busy', 'task_id', 'INTEGER'],
    ['manual_busy', 'event_id', 'TEXT'],
    ['manual_busy', 'counted', 'INTEGER NOT NULL DEFAULT 0'],
    ['users', 'practiced', 'INTEGER NOT NULL DEFAULT 0'],
    ['users', 'onboarded', 'INTEGER NOT NULL DEFAULT 0'],
    ['users', 'urgent_hint', 'INTEGER NOT NULL DEFAULT 0'],
    ['replies', 'urgent', 'INTEGER'],
    ['tasks', 'day', 'TEXT'],
    ['tasks', 'note', "TEXT NOT NULL DEFAULT ''"],
  ] as const)
    if (!has.get(table, column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`)
  const cache = new Map<string, StatementSync>()
  const st = (sql: string) => {
    let s = cache.get(sql)
    if (!s) {
      s = db.prepare(sql)
      cache.set(sql, s)
    }
    return s
  }
  return {
    run: (sql: string, ...p: SQLInputValue[]) => st(sql).run(...p),
    get: <T>(sql: string, ...p: SQLInputValue[]) => st(sql).get(...p) as T | undefined,
    all: <T>(sql: string, ...p: SQLInputValue[]) => st(sql).all(...p) as T[],
    tx: <T>(fn: () => T): T => {
      db.exec('BEGIN')
      try {
        const r = fn()
        db.exec('COMMIT')
        return r
      } catch (e) {
        db.exec('ROLLBACK')
        throw e
      }
    },
    close: () => db.close(),
  }
}
