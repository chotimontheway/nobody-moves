// Turns database rows into the answers of the API. Every status is the one at `now`, the time of the last block we read.
import { getAddress } from 'viem';
import { OURS } from '../shared/addresses.js';
import { statusAt } from '../shared/status.js';
import { PHASE, timesOf } from './store.js';

const PAGE = 24, MOST = 100, TOKENS = 8, TOKEN_ROOMS = 50, EVENTS = 500;
const KEPT = 50; // answers in memory
export const FILTERS = ['open', 'locked', 'over', 'all'];

const OUR_WALLETS = Object.values(OURS).flat().map((wallet) => `'${wallet}'`).join();
const SELECT_ROOM = `
  SELECT rooms.*, tokens.*,
    opening.wallet AS opener, opening.at AS opened_at,
    (SELECT at FROM events WHERE room_id = rooms.id AND kind = 'answered') AS answered_at,
    (SELECT units FROM members WHERE room_id = rooms.id AND wallet = tokens.creator AND left_at IS NULL) AS creator_units,
    (SELECT min(wallet IN (${OUR_WALLETS})) FROM members WHERE room_id = rooms.id) AS only_ours
  FROM rooms JOIN tokens ON tokens.address = rooms.token
  LEFT JOIN events AS opening ON opening.room_id = rooms.id AND opening.kind = 'opened'`;

const toToken = (row) => ({
  address: row.address, name: row.name, symbol: row.symbol, creator: row.creator, supplyUnits: row.supply_units, createdAt: row.created_at,
});

const toRoom = (row, now) => ({
  id: row.id, token: toToken(row), opener: row.opener, openedAt: row.opened_at,
  gatherEnd: row.gather_end, leaveUntil: row.leave_until, window: row.window, lock: row.lock, goalBps: row.goal_bps,
  practice: Boolean(row.practice), answer: row.answer,
  goal: row.goal, full: row.full, cap: row.cap, least: row.least, seat: row.seat, total: row.total, members: row.members,
  status: statusAt(timesOf(row), now),
  creatorUnits: row.creator_units ?? '0', fullTotal: row.full_total, fullMembers: row.full_members, answeredAt: row.answered_at,
  onlyOurs: Boolean(row.only_ours),
});

export function createAnswers(store) {
  const nowOf = () => store.head().time;

  const kept = new Map();
  let keptBlock = null;
  /** The answer for a whole room or token takes some milliseconds to put together, and stays the same until a new block is read. */
  function keep(key, make) {
    const { block } = store.head();
    if (block !== keptBlock || kept.size >= KEPT) kept.clear();
    keptBlock = block;
    if (!kept.has(key)) kept.set(key, make());
    return kept.get(key);
  }

  const roomOf = (id, now) => {
    const row = store.one(`${SELECT_ROOM} WHERE rooms.id = ?`, id);
    return row ? toRoom(row, now) : null;
  };

  /**
   * Open rooms: the fullest first. All others: the newest first. A cursor is the place of the last room of a page.
   * @param {{filter: string, token?: string, practice: boolean, cursor?: [number, number]}} question
   */
  function list({ filter, token = null, practice, cursor }) {
    const now = nowOf(), [place, id] = cursor ?? [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER];
    const found = store.all(
      `WITH listed AS (
         SELECT id, CASE ?2 WHEN 'open' THEN CAST(1e6 * total / full AS INTEGER) ELSE 0 END AS place FROM rooms
         WHERE practice = ?3 AND (?4 IS NULL OR token = ?4) AND (?2 = 'all' OR ${PHASE} = ?2)
       ) SELECT * FROM listed WHERE (place, id) < (?5, ?6) ORDER BY place DESC, id DESC LIMIT ?7`,
      now, filter, Number(practice), token, place, id, PAGE + 1);
    const page = found.slice(0, PAGE), last = page.at(-1);
    return { now, rooms: page.map((row) => roomOf(row.id, now)), next: found.length > PAGE ? `${last.place}.${last.id}` : null };
  }

  const room = (id) => keep(id, () => {
    const now = nowOf(), found = roomOf(id, now);
    return found && {
      now, room: found,
      members: store.all(
        `SELECT wallet, units, joined_at AS joinedAt, last_ballot_at AS lastBallotAt, ballots, left_at AS "left"
         FROM members WHERE room_id = ? ORDER BY place`, id),
      events: store.all('SELECT kind, at, tx, wallet, units, data FROM events WHERE room_id = ? ORDER BY block DESC, log_index DESC LIMIT ?', id, EVENTS)
        .reverse().map((event) => ({ ...event, data: JSON.parse(event.data) })),
    };
  });

  function wallet(address) {
    const now = nowOf();
    const rows = store.all(
      'SELECT room_id, units, left_at FROM members JOIN rooms ON id = room_id WHERE wallet = ? ORDER BY room_id DESC LIMIT ?', getAddress(address), MOST);
    return { now, rooms: rows.map((row) => ({ room: roomOf(row.room_id, now), units: row.units, left: row.left_at })) };
  }

  /** Tokens that have a room, by name, symbol or address. Those with the most real rooms first. */
  const tokens = (text) => store.all(
    `SELECT * FROM tokens WHERE instr(lower(name), lower(?1)) OR instr(lower(symbol), lower(?1)) OR lower(address) = lower(?1)
     ORDER BY (SELECT count(*) FROM rooms WHERE token = address AND NOT practice) DESC, created_block DESC LIMIT ${TOKENS}`, text).map(toToken);

  /** The token and OpenFour's vault of it, or null when we do not know it yet. */
  function token(address) {
    const row = store.one('SELECT * FROM tokens WHERE address = ?', getAddress(address));
    return row ? { ...toToken(row), vault: row.vault } : null;
  }

  /** The newest real rooms of a token, and what became of all of them. Opening a room is free, so empty ones never push out those that somebody used. */
  const tokenRooms = (address) => keep(getAddress(address), () => {
    const now = nowOf(), of = 'WHERE rooms.token = ? AND NOT practice';
    return {
      now, rooms: store.all(`${SELECT_ROOM} ${of} ORDER BY EXISTS (SELECT 1 FROM members WHERE room_id = rooms.id) DESC, rooms.id DESC LIMIT ?`, getAddress(address), TOKEN_ROOMS)
        .map((row) => toRoom(row, now)).sort((a, b) => b.id - a.id),
      record: { ...store.one(
        `SELECT count(*) AS opened, count(iif(leave_until > 0 AND leave_until <= ?2, 1, NULL)) AS filled, count(iif(answer = 1, 1, NULL)) AS locked,
           count(iif(answer = 2, 1, NULL)) AS notEnough, count(iif(answer = 1 AND leave_until + window + lock <= ?2, 1, NULL)) AS kept
         FROM rooms ${of.replace('?', '?1')}`, getAddress(address), now) },
    };
  });

  return { list, room, wallet, tokens, token, tokenRooms };
}
