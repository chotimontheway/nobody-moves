// Copies public chain data into the database.
// What a room IS comes from getRoom at a finalized block. Events only add its history and who is inside, because a public
// node can refuse a range or answer with nothing. The two must agree, else the events are read again. Meanwhile new ones go on.
import { getAddress, parseEventLogs, zeroHash } from 'viem';
import { ABI, ADDR, START_BLOCK } from '../shared/chain.js';
import { HISTORY_CHUNK, pastReader } from './history.js';
import { log } from './rpc.js';
import { PHASE } from './store.js';
import { ageOf, findToken } from './tokens.js';

const CHUNK = 5_000; // the public node refuses more than 10,000 blocks at once on some of its machines
const CHUNKS_PER_ROUND = 40, SLOW_MS = 10_000; // the states stay fresh while a long gap is being read
const OVERLAP = 200; // blocks read again near the newest one, in case a machine behind the node answered too early
const ONE_HOUR = 8_000; // blocks. Older events come from the second node, see history.js
const SECOND_LOOK = 3_000; // blocks, more than pass in LOOK_AT_ALL. A missing ballot does not show in any number, so recent events are read twice
const REWIND_FIRST = 60, REWIND_MOST = 6 * 3600; // seconds between two tries to find missing events
const LOOK_AT_ALL = 600; // seconds. Then rooms are read too that should not have changed.
const BUSY = 120; // seconds after an event in which somebody is probably watching

/** Contract events by name: the kind, the wallet, its units, and what else to keep. */
const KINDS = {
  RoomOpened: (a) => ['opened', a.opener],
  Joined: (a) => ['joined', a.wallet, a.added, { holds: String(a.units), total: String(a.total) }],
  BallotChanged: (a) => ['ballot', a.wallet],
  RoomFull: (a) => ['full', null, null, { leaveUntil: Number(a.leaveUntil), total: String(a.total) }],
  RoomReopened: (a) => ['reopened', null, null, { total: String(a.total) }],
  CountStarted: () => ['counting'],
  Answered: (a) => ['answered', null, null, { locked: a.locked }],
  TakenOut: (a) => [a.early ? 'left' : 'takenOut', a.wallet, a.units, { total: String(a.total) }],
};

/**
 * Who is or was in a room, in the order they came. Coming back continues the same member.
 * @param {{kind: string, at: number, wallet: string, data: string | null}[]} events of one room, oldest first
 */
export function membersOf(events) {
  const members = new Map();
  for (const { kind, at, wallet, data } of events) {
    if (kind === 'joined') {
      const known = members.get(wallet) ?? { wallet, joinedAt: at, ballots: 0 };
      members.set(wallet, { ...known, units: JSON.parse(data).holds, lastBallotAt: at, ballots: known.ballots + 1, leftAt: null });
    }
    const member = members.get(wallet); // unknown when the node left out the event of the deposit
    if (kind === 'ballot' && member) Object.assign(member, { lastBallotAt: at, ballots: member.ballots + 1 });
    if ((kind === 'left' || kind === 'takenOut') && member) member.leftAt = at;
  }
  return [...members.values()];
}

/**
 * @param {{client: import('viem').PublicClient, history?: import('viem').PublicClient, store: object}} parts
 *   history: the node for blocks that `client` has forgotten
 * @returns {{round: () => Promise<boolean>, repair: () => Promise<void>, findAges: () => Promise<void>, isBusy: () => boolean}}
 *   round reads everything new, false when there is no newer block. repair reads old events again when some may be missing
 */
export function createIndexer({ client, history, store }) {
  const past = pastReader(client, history);
  let allAt = 0; // when every room with tokens in it was read

  async function round() {
    const block = await client.getBlock({ blockTag: 'finalized' });
    const now = { block: Number(block.number), time: Number(block.timestamp) };
    if (now.block <= (store.head()?.block ?? 0)) return false;

    const all = now.time - allAt >= LOOK_AT_ALL, ids = changing(all);
    const known = store.one('SELECT max(id) AS id FROM rooms').id ?? 0;
    const count = Number(await client.readContract({ address: ADDR.rooms, abi: ABI.rooms, functionName: 'roomCount', blockNumber: BigInt(now.block) }));
    for (let id = known + 1; id <= count; id++) ids.push(id);
    if (await readEvents(now, ids)) {
      compare(now);
      if (all) readAgain(now.block - SECOND_LOOK);
    }
    if (all) allAt = now.time;
    return true;
  }

  // ---- rooms ----

  /** Every room that the clock or a wallet can still change. @param {boolean} all also rooms that are over, when tokens are left in them */
  function changing(all) {
    const before = store.head()?.time ?? 0;
    return store.all(`SELECT id FROM rooms WHERE ${PHASE} != 'over' OR NOT whole OR (?2 AND total != '0')`, before, Number(all)).map(({ id }) => id);
  }

  /** @returns {Promise<() => void>} writes what these rooms are at this block */
  async function readRooms(now, ids) {
    const rooms = ids.length ? await client.multicall({
      allowFailure: false, blockNumber: BigInt(now.block), batchSize: 16_384,
      contracts: ids.map((id) => ({ address: ADDR.rooms, abi: ABI.rooms, functionName: 'getRoom', args: [BigInt(id)] })),
    }) : [];
    await learnTokens(rooms.map((room) => room.token));
    return () => rooms.forEach((r, i) => store.run(
      `INSERT INTO rooms VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 0)
       ON CONFLICT (id) DO UPDATE SET leave_until = excluded.leave_until, answer = excluded.answer, total = excluded.total,
         members = excluded.members, counting = excluded.counting, whole = 0`,
      ids[i], getAddress(r.token), r.gatherEnd, r.leaveUntil, r.window, r.lock, r.goalBps, Number(r.practice), r.answer,
      String(r.goal), String(r.full), String(r.cap), String(r.least), String(r.seat), String(r.total), r.members, Number(r.enough !== zeroHash),
    ));
  }

  async function learnTokens(list) {
    for (const address of new Set(list.map((token) => getAddress(token)))) {
      if (store.one('SELECT 1 FROM tokens WHERE address = ?', address)) continue;
      const token = await findToken(client, past, address);
      if (!token) throw new Error(`${address} has a room but OpenFour does not know it`);
      store.run('INSERT OR IGNORE INTO tokens VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        token.address, token.name, token.symbol, token.creator, token.vault, token.supplyUnits, token.createdBlock, token.createdAt);
    }
  }

  /** Asks again for the age of tokens whose first block no node could show. */
  async function findAges() {
    for (const { address, created_block: block } of store.all('SELECT address, created_block FROM tokens WHERE created_at IS NULL')) {
      store.run('UPDATE tokens SET created_at = ? WHERE address = ?', await ageOf(past, block), address);
    }
  }

  // ---- events ----

  /**
   * Reads these rooms and all new events. Near the newest block both are saved as one, so that nobody sees a room that
   * does not fit its members. The rooms do not wait for a long gap or for a node that has no events for us.
   * @returns {Promise<boolean>} true when all events up to now are there, false when the next round goes on
   */
  async function readEvents(now, ids) {
    const target = now.block, next = (store.meta('events') ?? START_BLOCK - 1) + 1, began = Date.now(), read = new Set(ids);
    let saveRooms = await readRooms(now, ids);
    const flush = () => {
      saveRooms?.();
      saveRooms = null;
      store.setMeta('block', now.block);
      store.setMeta('time', now.time);
    };
    let from = Math.max(START_BLOCK, next > target - CHUNK ? next - OVERLAP : next);
    if (from <= target - CHUNK) store.transaction(flush);
    try {
      for (let n = 0; n < CHUNKS_PER_ROUND && from <= target; n++) {
        const { events, to } = await readChunk(from, target, target);
        const others = [...new Set(events.map(({ args }) => Number(args.id)))].filter((id) => !read.has(id)); // over, but somebody took out
        const saveOthers = await readRooms(now, others);
        others.forEach((id) => read.add(id));
        store.transaction(() => {
          flush();
          saveOthers();
          saveAll(events);
          store.setMeta('events', to);
        });
        from = to + 1;
        if (Date.now() - began > SLOW_MS) break;
      }
    } finally {
      if (saveRooms) store.transaction(flush);
    }
    return from > target;
  }

  /** The events from this block on, as many as one request gives. @returns {Promise<{events: object[], to: number}>} to: the last block of them */
  async function readChunk(from, last, newest) {
    const isOld = history && from < newest - ONE_HOUR, node = isOld ? history : client;
    const to = Math.min(from + (isOld ? HISTORY_CHUNK : CHUNK) - 1, last);
    const raw = await node.getLogs({ fromBlock: BigInt(from), toBlock: BigInt(to), address: ADDR.rooms });
    const events = parseEventLogs({ abi: ABI.rooms, logs: raw });
    // Most nodes put the time into each event. For the others the blocks are read.
    const times = new Map(events.map((event) => [event.blockNumber, event.blockTimestamp]));
    for (const [blockNumber, time] of times) {
      if (time === undefined) times.set(blockNumber, (await past((one) => one.getBlock({ blockNumber }))).timestamp);
    }
    return { to, events: events.map((event) => ({ ...event, at: Number(times.get(event.blockNumber)) })) };
  }

  function saveAll(events) {
    for (const id of new Set(events.filter(save).map(({ args }) => Number(args.id)))) saveMembers(id);
  }

  /** @returns {boolean} false when we had this event already */
  function save({ eventName, args, at, blockNumber, logIndex, transactionHash }) {
    const [kind, wallet = null, units = null, data = null] = KINDS[eventName](args);
    return store.run('INSERT OR IGNORE INTO events VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', Number(blockNumber), logIndex, transactionHash, at,
      Number(args.id), kind, wallet, units === null ? null : String(units), data && JSON.stringify(data)) > 0;
  }

  /** From all events of the room, so it does not matter in which order they reached us. */
  function saveMembers(id) {
    const events = store.all('SELECT kind, at, wallet, data FROM events WHERE room_id = ? ORDER BY block, log_index', id);
    store.run('DELETE FROM members WHERE room_id = ?', id);
    membersOf(events).forEach((m, place) => store.run('INSERT INTO members VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      id, m.wallet, place, m.units, m.joinedAt, m.lastBallotAt, m.ballots, m.leftAt));
  }

  // ---- do both agree? ----

  function compare(now) {
    const gaps = [];
    store.transaction(() => {
      for (const room of store.all('SELECT * FROM rooms WHERE NOT whole ORDER BY id')) {
        if (!isExplained(room)) { gaps.push(room.id); continue; }
        store.run('UPDATE rooms SET whole = 1 WHERE id = ?', room.id);
        if (room.leave_until && room.leave_until <= now.time && room.full_total === null) {
          // Nobody can leave between the last call and the end. Who is gone by now left after it.
          const out = store.all("SELECT units FROM events WHERE room_id = ? AND kind = 'takenOut'", room.id);
          const total = out.reduce((sum, { units }) => sum + BigInt(units), BigInt(room.total));
          store.run('UPDATE rooms SET full_total = ?, full_members = ? WHERE id = ?', String(total), room.members + out.length, room.id);
        }
      }
    });
    if (gaps.length) return fillGap(now, gaps[0]);
    if (store.meta('rewindPause') !== REWIND_FIRST) store.setMeta('rewindPause', REWIND_FIRST);
  }

  function isExplained(room) {
    const events = store.all("SELECT kind, data FROM events WHERE room_id = ? AND kind IN ('opened', 'full', 'counting', 'answered')", room.id);
    const has = (kind, fits = () => true) => events.some((event) => event.kind === kind && fits(JSON.parse(event.data)));
    const inside = store.all('SELECT units FROM members WHERE room_id = ? AND left_at IS NULL', room.id);
    return has('opened') && (!room.leave_until || has('full', ({ leaveUntil }) => leaveUntil === room.leave_until))
      && (!room.counting || has('counting')) && (!room.answer || has('answered'))
      && inside.length === room.members && inside.reduce((sum, { units }) => sum + BigInt(units), 0n) === BigInt(room.total);
  }

  /** Reads again from where this room was opened, or the room before it. Longer and longer pauses in between. */
  function fillGap(now, id) {
    const pause = store.meta('rewindPause') ?? REWIND_FIRST;
    if (now.time - (store.meta('rewound') ?? 0) < pause) return;
    const { block } = store.one("SELECT max(block) AS block FROM events WHERE room_id <= ? AND kind = 'opened'", id);
    if (!readAgain(block ?? START_BLOCK)) return;
    log(`events are missing for room ${id}, reading them again`);
    store.setMeta('rewound', now.time);
    store.setMeta('rewindPause', Math.min(pause * 2, REWIND_MOST));
  }

  /** Plans to read all events from this block to the newest that we have once more. @returns {boolean} false while such a plan is not finished */
  function readAgain(block) {
    if (store.meta('again') !== null) return false;
    store.setMeta('again', Math.max(START_BLOCK, block));
    store.setMeta('againTo', store.meta('events'));
    return true;
  }

  /** Works on that plan for some seconds. On its own, because old blocks take long and new events must not wait. */
  async function repair() {
    const began = Date.now();
    for (let from; (from = store.meta('again')) !== null && Date.now() - began < SLOW_MS;) {
      const last = store.meta('againTo'), { events, to } = await readChunk(from, last, store.head().block);
      store.transaction(() => {
        saveAll(events); // nothing twice, and nothing saved is lost
        store.setMeta('again', to < last ? to + 1 : null);
      });
    }
  }

  /** Is a practice room running, or did something just happen? Then somebody is probably watching. */
  function isBusy() {
    const now = store.head()?.time ?? 0;
    return Boolean(store.one(`SELECT 1 FROM rooms WHERE practice AND ${PHASE} = 'open' LIMIT 1`, now)
      ?? store.one('SELECT 1 FROM (SELECT at FROM events ORDER BY block DESC LIMIT 1) WHERE at > ?', now - BUSY));
  }

  return { round, repair, findAges, isBusy };
}
