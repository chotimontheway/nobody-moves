// The database: a copy of public chain data, push subscriptions and the daily limits of practice. No ballot is ever in it.
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS meta (name TEXT PRIMARY KEY, value) WITHOUT ROWID;

  -- created_at NULL: no node could tell it yet.
  CREATE TABLE IF NOT EXISTS tokens (
    address TEXT PRIMARY KEY, name TEXT NOT NULL, symbol TEXT NOT NULL, creator TEXT NOT NULL, vault TEXT NOT NULL,
    supply_units TEXT NOT NULL, created_block INTEGER NOT NULL, created_at INTEGER
  ) WITHOUT ROWID;

  -- What getRoom says, read again while something can change. Amounts are text, because they can be larger than a JS number.
  CREATE TABLE IF NOT EXISTS rooms (
    id INTEGER PRIMARY KEY, token TEXT NOT NULL, gather_end INTEGER NOT NULL, leave_until INTEGER NOT NULL,
    window INTEGER NOT NULL, lock INTEGER NOT NULL, goal_bps INTEGER NOT NULL, practice INTEGER NOT NULL, answer INTEGER NOT NULL,
    goal TEXT NOT NULL, full TEXT NOT NULL, cap TEXT NOT NULL, least TEXT NOT NULL, seat TEXT NOT NULL,
    total TEXT NOT NULL, members INTEGER NOT NULL,
    counting INTEGER NOT NULL,   -- 1: the count has started
    full_total TEXT, full_members INTEGER, -- when the last call ended
    whole INTEGER NOT NULL       -- 1: the events we have explain this state
  );
  CREATE INDEX IF NOT EXISTS rooms_by_token ON rooms (token);

  CREATE TABLE IF NOT EXISTS events (
    block INTEGER NOT NULL, log_index INTEGER NOT NULL, tx TEXT NOT NULL, at INTEGER NOT NULL,
    room_id INTEGER NOT NULL, kind TEXT NOT NULL, wallet TEXT, units TEXT, data TEXT,
    PRIMARY KEY (block, log_index)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS events_by_room ON events (room_id, block, log_index);

  -- Made from the events of a room, again after every change. left_at NULL: still inside.
  CREATE TABLE IF NOT EXISTS members (
    room_id INTEGER NOT NULL, wallet TEXT NOT NULL, place INTEGER NOT NULL, units TEXT NOT NULL, joined_at INTEGER NOT NULL,
    last_ballot_at INTEGER NOT NULL, ballots INTEGER NOT NULL, left_at INTEGER,
    PRIMARY KEY (room_id, wallet)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS members_by_wallet ON members (wallet, room_id);

  CREATE TABLE IF NOT EXISTS follows (
    room_id INTEGER NOT NULL, endpoint TEXT NOT NULL, keys TEXT NOT NULL,
    PRIMARY KEY (room_id, endpoint)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS follows_by_endpoint ON follows (endpoint);
  -- One row for each room, moment and browser, so nobody hears the same thing twice. next_try NULL: finished.
  CREATE TABLE IF NOT EXISTS notices (
    room_id INTEGER NOT NULL, moment TEXT NOT NULL, endpoint TEXT NOT NULL, keys TEXT NOT NULL,
    tries INTEGER NOT NULL DEFAULT 0, next_try INTEGER,
    PRIMARY KEY (room_id, moment, endpoint)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS notices_waiting ON notices (next_try) WHERE next_try IS NOT NULL;

  -- What was handed out in the last day. who: a wallet, or a hash of the visitor's network.
  CREATE TABLE IF NOT EXISTS handouts (at INTEGER NOT NULL, kind TEXT NOT NULL, network TEXT NOT NULL, wallet TEXT);
  CREATE INDEX IF NOT EXISTS handouts_by_time ON handouts (at);
`;

/** 'open', 'locked' or 'over' at the time ?1. The same rules as statusAt, for questions about many rooms. */
export const PHASE = `CASE
  WHEN leave_until = 0 THEN iif(gather_end > ?1, 'open', 'over')
  WHEN answer = 0 THEN iif(leave_until + window + iif(practice, lock, 86400) > ?1, 'open', 'over')
  WHEN answer = 1 AND leave_until + window + lock > ?1 THEN 'locked'
  ELSE 'over' END`;

/** True for rooms that our runner answers. ?2 is our host: strangers can open practice rooms for nothing, again and again, and post their answers themselves. */
export const WE_ANSWER = "(NOT practice OR EXISTS (SELECT 1 FROM events WHERE room_id = id AND kind = 'opened' AND wallet = ?2))";

/** One file for each deployed contract. Room numbers start again at 1 in a new one, so two must never share a file. */
export const fileOf = (contract) => `${createHash('sha256').update(contract.toLowerCase()).digest('hex').slice(0, 16)}.db`;

/** A row of `rooms` as shared/status.js wants it. */
export const timesOf = (row) => ({
  gatherEnd: row.gather_end, leaveUntil: row.leave_until, window: row.window, lock: row.lock, practice: Boolean(row.practice), answer: row.answer,
});

/** @param {string} file a path, or ':memory:' in tests */
export function openStore(file) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; ${SCHEMA}`);

  const prepared = new Map();
  const query = (sql) => {
    if (!prepared.has(sql)) prepared.set(sql, db.prepare(sql));
    return prepared.get(sql);
  };
  const store = {
    all: (sql, ...values) => query(sql).all(...values),
    one: (sql, ...values) => query(sql).get(...values),
    run: (sql, ...values) => query(sql).run(...values).changes,

    /** Everything in `work` is saved, or nothing. `work` must not wait for anything. */
    transaction(work) {
      db.exec('BEGIN IMMEDIATE');
      try {
        work();
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },

    meta: (name) => store.one('SELECT value FROM meta WHERE name = ?', name)?.value ?? null,
    setMeta: (name, value) => store.run('INSERT OR REPLACE INTO meta VALUES (?, ?)', name, value),

    /** The block that the stored states belong to: {block, time}, or null before the first read. */
    head() {
      const time = store.meta('time');
      return time === null ? null : { block: store.meta('block'), time };
    },

    close: () => db.close(),
  };
  return store;
}
