// Browser notices about a followed room. No account, no name, only the browser's push address.
import { createHmac } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { generateVAPIDKeys, sendNotification } from 'web-push';
import { utc, words } from '../shared/format.js';
import { decideAt, isOver, statusAt, unlockAt } from '../shared/status.js';
import { createLimits } from './limits.js';
import { Refused, log } from './rpc.js';
import { timesOf } from './store.js';

const HOUR = 3_600, WEEK = 7 * 86_400;
const OLD_CHAIN = 120; // seconds. Behind that we do not know enough to tell anybody anything
const TRIES = 5;
const FOLLOWS_PER_BROWSER = 200;
// Anybody can invent addresses for notices, so there is an end to how many we keep.
const FOLLOWS_A_DAY = 100; // new ones from one network
const FOLLOWS_PER_ROOM = 2_000, FOLLOWS_IN_ALL = 20_000;
const LONGEST_ADDRESS = 1_000; // characters, real ones are shorter
const AT_ONCE = 100; // notices on their way at the same time
// The push services of Chrome and Edge, Firefox, Safari and Windows. We never send a request to any other host.
const HOSTS = /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([\w-]+\.)*push\.apple\.com|([\w-]+\.)+notify\.windows\.com)$/;

/** The server's own key pair. Made once and kept, because every subscription is tied to it. */
export function loadVapidKeys(dataDir, env = process.env) {
  if (env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY) return { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY };
  const file = join(dataDir, 'vapid.json');
  if (!existsSync(file)) writeFileSync(file, JSON.stringify(generateVAPIDKeys()), { mode: 0o600 });
  return JSON.parse(readFileSync(file, 'utf8'));
}

const isBytes = (text, length) => typeof text === 'string' && /^[\w-]+=*$/.test(text) && Buffer.from(text, 'base64url').length === length;

function readSubscription(value) {
  const { endpoint, keys } = value ?? {};
  const url = typeof endpoint === 'string' && URL.canParse(endpoint) ? new URL(endpoint) : null;
  if (url?.protocol !== 'https:' || url.href.length > LONGEST_ADDRESS || url.port || !HOSTS.test(url.hostname) || !isBytes(keys?.p256dh, 65) || !isBytes(keys?.auth, 16)) {
    throw new Refused(400, 'This browser gave us an address for notices that we cannot use.');
  }
  return { endpoint: url.href, keys: JSON.stringify({ p256dh: keys.p256dh, auth: keys.auth }) };
}

/**
 * What a follower should know at this moment, or null.
 * @param {object} row of `rooms`, with the symbol of the token
 * @param {{kind: string, at: number} | undefined} turn the last time that the room got full or gathered again
 * @returns {null | {moment: string, until: number, title: string, body: string}} moment: never the same for two different things.
 *   until: when this stops being true
 */
function noticeOf(row, turn, now) {
  const room = timesOf(row), name = `the ${row.symbol} room`, Name = `The ${row.symbol} room`, decide = decideAt(room), unlock = unlockAt(room);
  switch (statusAt(room, now)) {
    case 'LastCall': return {
      moment: `full ${room.leaveUntil}`, until: room.leaveUntil, title: `Last call in ${name}`,
      body: `It is full. Everybody can still leave until ${utc(room.leaveUntil, now)}. If it is still full then, nobody can leave until the answer is there.`,
    };
    case 'Gathering': return turn?.kind !== 'reopened' ? null : {
      moment: `again ${turn.at}`, until: room.gatherEnd, title: `${Name} gathers again`,
      body: BigInt(row.total) >= BigInt(row.full)
        ? 'The creator of the token left during the last call. The room waits for the creator, and nobody else can join. You can leave at any time until the creator is back, and for an hour after that.'
        : `Somebody left during the last call, so it is not full any more. You can join or leave until ${utc(room.gatherEnd, now)}.`,
    };
    case 'Deciding': return room.window <= 2 * HOUR || decide - now > HOUR ? null : {
      moment: `last hour ${decide}`, until: decide, title: `Ballots close in ${words(decide - now)}`,
      body: `You can still change your ballot in ${name} until ${utc(decide, now)}.`,
    };
    case 'Locked': return {
      moment: 'locked', until: unlock, title: `${Name} is locked`,
      body: `Ballots for at least two thirds of the tokens said lock. All tokens in the room stay until ${utc(unlock, now)}.`,
    };
    case 'NotEnough': return {
      moment: 'not enough', until: now + WEEK, title: `${Name} is not locked`,
      body: 'Ballots for less than two thirds of the tokens said lock. Everybody can take everything out now.',
    };
    case 'Unlocked': return {
      moment: 'unlocked', until: now + WEEK, title: `The lock of ${name} has ended`, body: 'Everybody can take everything out now.',
    };
    case 'NotFull': return {
      moment: 'not full', until: now + WEEK, title: `${Name} did not fill up`, body: 'The time to gather is over. Everybody can take everything out now.',
    };
    case 'NoAnswer': return {
      moment: 'no answer', until: now + WEEK, title: `${Name} got no answer`,
      body: 'The count of the ballots did not arrive in time, so nothing is locked. Everybody can take everything out now.',
    };
    default: return null;
  }
}

/** @param {{store: object, limits?: object, siteUrl: string, vapid: {publicKey: string, privateKey: string}, send?: typeof sendNotification}} parts */
export function createPush({ store, limits = createLimits(store), siteUrl, vapid, send = sendNotification }) {
  /** The push service can read the topic and replaces older notices by it. So it must not tell which room this is. */
  const topicOf = (id, endpoint) => createHmac('sha256', vapid.privateKey).update(`${id} ${endpoint}`).digest('base64url').slice(0, 32);
  const contact = siteUrl.startsWith('https:') ? siteUrl : 'mailto:local@example.com'; // push services want one of these two
  const nowSec = () => Math.floor(Date.now() / 1000);

  const findRow = (id) => store.one('SELECT rooms.*, symbol FROM rooms JOIN tokens ON address = token WHERE id = ?', id);
  // Always at the time that our data belongs to. By our own clock a room could seem to have ended without the last wallet
  // or the answer, only because we have not read that block yet.
  const statusOf = (row) => statusAt(timesOf(row), store.head().time);
  const noticeFor = (row) => noticeOf(row, store.one(
    "SELECT kind, at FROM events WHERE room_id = ? AND kind IN ('full', 'reopened') ORDER BY block DESC, log_index DESC LIMIT 1", row.id), store.head().time);

  /** @param {string} network of the visitor */
  function follow(body, network) {
    const { endpoint, keys } = readSubscription(body.subscription), row = findRow(readId(body.roomId));
    if (!row) throw new Refused(404, 'We do not know this room.');
    if (isOver(statusOf(row))) throw new Refused(409, 'This room is over, so there is nothing left to tell you.');
    if (!store.one('SELECT 1 FROM follows WHERE room_id = ? AND endpoint = ?', row.id, endpoint)) {
      const { browser, room, all } = store.one(`SELECT (SELECT count(*) FROM follows WHERE endpoint = ?) AS browser,
        (SELECT count(*) FROM follows WHERE room_id = ?) AS room, (SELECT count(*) FROM follows) AS "all"`, endpoint, row.id);
      if (browser >= FOLLOWS_PER_BROWSER) throw new Refused(409, `This browser already follows ${FOLLOWS_PER_BROWSER} rooms.`);
      if (limits.ofNetwork('follow', network) >= FOLLOWS_A_DAY) throw new Refused(429, 'Your network already followed many rooms today. Try again tomorrow.');
      if (room >= FOLLOWS_PER_ROOM || all >= FOLLOWS_IN_ALL) throw new Refused(503, 'We cannot send notices to more browsers right now.');
      limits.add('follow', network);
    }
    store.run('INSERT OR REPLACE INTO follows VALUES (?, ?, ?)', row.id, endpoint, keys);
    // What the visitor sees on the page right now is no news.
    const notice = noticeFor(row);
    if (notice) store.run('INSERT OR IGNORE INTO notices VALUES (?, ?, ?, ?, 0, NULL)', row.id, notice.moment, endpoint, keys);
  }

  function unfollow(body) {
    const { endpoint } = readSubscription(body.subscription), id = readId(body.roomId);
    store.run('DELETE FROM follows WHERE room_id = ? AND endpoint = ?', id, endpoint);
    store.run('UPDATE notices SET next_try = NULL WHERE room_id = ? AND endpoint = ?', id, endpoint);
  }

  const readId = (id) => {
    if (!Number.isSafeInteger(Number(id)) || Number(id) < 1) throw new Refused(400, 'Which room do you want to follow?');
    return Number(id);
  };

  /** Writes down who has to hear what. The key of the table makes every notice a single one, also after a restart. */
  function collect() {
    for (const { room_id: id } of store.all('SELECT DISTINCT room_id FROM follows')) {
      const row = findRow(id), notice = noticeFor(row);
      store.transaction(() => {
        if (notice) store.run('INSERT OR IGNORE INTO notices SELECT room_id, ?, endpoint, keys, 0, 0 FROM follows WHERE room_id = ?', notice.moment, id);
        if (isOver(statusOf(row))) store.run('DELETE FROM follows WHERE room_id = ?', id);
      });
    }
    // A finished notice is only kept to not send it twice. Without followers the push addresses in it are of no use.
    store.run('DELETE FROM notices WHERE next_try IS NULL AND room_id NOT IN (SELECT room_id FROM follows)');
  }

  async function deliver({ room_id: id, moment, endpoint, keys, tries }) {
    const where = 'WHERE room_id = ? AND moment = ? AND endpoint = ?', now = nowSec();
    // Planned before sending, so that a crash in between cannot start an endless loop.
    store.run(`UPDATE notices SET tries = tries + 1, next_try = ? ${where}`, tries + 1 < TRIES ? now + 60 * 4 ** tries : null, id, moment, endpoint);

    const notice = noticeFor(findRow(id));
    if (notice?.moment === moment && notice.until > now) { // else it is not true any more
      const { title, body, until } = notice;
      try {
        await send({ endpoint, keys: JSON.parse(keys) }, JSON.stringify({ title, body, url: `${siteUrl}/r/${id}`, tag: `room-${id}` }), {
          // The push service drops what it could not deliver before it stops being true, or before the next notice came.
          vapidDetails: { subject: contact, ...vapid }, TTL: until - now, topic: topicOf(id, endpoint), urgency: 'high', timeout: 10_000,
        });
      } catch (error) {
        if (error.statusCode === 404 || error.statusCode === 410) store.run('DELETE FROM follows WHERE endpoint = ?', endpoint); // the browser gave this address up
        else {
          log('a notice was not delivered:', error.statusCode ?? error.code ?? error.message);
          if (error.statusCode !== 400) return; // trying again does not mend an address that was never real
        }
      }
    }
    store.run(`UPDATE notices SET next_try = NULL ${where}`, id, moment, endpoint);
  }

  return {
    publicKey: vapid.publicKey, follow, unfollow,
    async round() {
      const head = store.head();
      if (!head || nowSec() - head.time > OLD_CHAIN) return;
      collect();
      const waiting = store.all('SELECT * FROM notices WHERE next_try <= ? LIMIT 1000', nowSec());
      for (let i = 0; i < waiting.length; i += AT_ONCE) await Promise.all(waiting.slice(i, i + AT_ONCE).map(deliver));
    },
  };
}
