import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PRACTICE, USUAL } from '../shared/rules.js';
import { createIndexer } from './indexer.js';
import { createPush, loadVapidKeys } from './push.js';
import { CREATOR, DAY, HOUR, emptyStore, fakeChain, useClock, who } from './testing.js';

const keys = { p256dh: Buffer.alloc(65, 4).toString('base64url'), auth: Buffer.alloc(16, 7).toString('base64url') };
const browser = (name) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${name}`, keys });
const VAPID = { publicKey: 'public', privateKey: 'private' };

function setup(t) {
  const chain = fakeChain(), store = emptyStore(), sent = [];
  useClock(t, chain);
  const indexer = createIndexer({ client: chain.client, store });
  const s = {
    chain, store, sent, indexer, failWith: null,
    start: () => {
      s.push = createPush({
        store, siteUrl: 'https://site.test', vapid: VAPID,
        async send(subscription, payload, options) {
          sent.push({ to: subscription.endpoint.split('/').at(-1), ...JSON.parse(payload), options });
          if (s.failWith) throw Object.assign(new Error('refused'), { statusCode: s.failWith });
        },
      });
    },
    /** Some time passes, and the server looks once a minute. */
    async wait(seconds = 5) {
      for (let left = seconds; left > 0; left -= 60) { chain.wait(Math.min(left, 60)); await indexer.round(); await s.push.round(); }
    },
    fill: (id, from = 1) => { for (let n = from; n <= 10; n++) chain.join(id, who(n)); },
    follow: (name, roomId) => s.push.follow({ subscription: browser(name), roomId }, 'net'),
    titles: () => sent.map(({ to, title }) => `${to}: ${title}`),
  };
  s.start();
  return s;
}

test('every moment of a room is told once to each browser, also after a restart', async (t) => {
  const s = setup(t), { chain } = s, id = chain.open();
  for (let n = 1; n <= 9; n++) chain.join(id, who(n));
  await s.wait();
  for (const name of ['ann', 'ann', 'bob']) s.follow(name, id);
  await s.wait(600);
  assert.deepEqual(s.titles(), []);
  chain.join(id, who(10));
  await s.wait();
  s.start();
  await s.wait();
  assert.deepEqual(s.titles(), ['ann: Last call in the PLUM room', 'bob: Last call in the PLUM room']);
  s.push.unfollow({ subscription: browser('bob'), roomId: id });
  chain.takeOut(id, who(10));
  await s.wait();
  chain.join(id, who(10));
  await s.wait(HOUR + 5);
  await s.wait(chain.rooms[id - 1].leaveUntil + 11 * HOUR - chain.time() - 30);
  assert.equal(s.sent.length, 4, 'nothing happens before the last hour');
  await s.wait(90);
  chain.toCount(id);
  chain.close(id);
  chain.answer(id, true);
  await s.wait();
  await s.wait(7 * DAY);
  await s.wait();
  assert.deepEqual(s.titles().slice(2), [
    'ann: The PLUM room gathers again', 'ann: Last call in the PLUM room', 'ann: Ballots close in 59 minutes', 'ann: The PLUM room is locked', 'ann: The lock of the PLUM room has ended',
  ]);
  const { url, tag, body, options } = s.sent[0];
  assert.deepEqual([url, tag], ['https://site.test/r/1', 'room-1']);
  assert.match(body, /Everybody can still leave until .* UTC/);
  assert.deepEqual(options.vapidDetails, { subject: 'https://site.test', ...VAPID });
  assert.match(options.topic, /^[\w-]{32}$/, 'the push service can read it, so it does not name the room');
  assert.equal(new Set(s.sent.filter(({ to }) => to === 'ann').map((notice) => notice.options.topic)).size, 1, 'a new notice of the room replaces the last one');
  assert.notEqual(s.sent[1].options.topic, options.topic, 'two browsers in one room have nothing in common');
  assert.ok(options.TTL <= HOUR && options.TTL > HOUR - 10, 'not delivered when it is no longer true');
  for (const table of ['follows', 'notices']) assert.equal(s.store.one(`SELECT count(*) AS n FROM ${table}`).n, 0, 'nothing is kept after the end');
});

test('the other ends', async (t) => {
  const s = setup(t), { chain } = s;
  const ids = [chain.open({ ...USUAL, gather: DAY }), chain.open(), chain.open()];
  await s.wait();
  for (const id of ids) s.follow('ann', id);
  for (const id of ids.slice(1)) s.fill(id);
  await s.wait();
  s.sent.length = 0;
  chain.toCount(2);
  chain.close(2);
  chain.answer(2, false);
  await s.wait();
  await s.wait(2 * DAY);
  assert.deepEqual(s.titles(), ['ann: The PLUM room is not locked', 'ann: The PLUM room did not fill up', 'ann: The PLUM room got no answer']);
  assert.ok(s.sent.every(({ body }) => /Everybody can take everything out now\.$/.test(body)));
});

test('a room that gathers again says who can join', async (t) => {
  const s = setup(t), { chain } = s, id = chain.open({ ...USUAL, creatorSeat: true });
  s.fill(id);
  chain.join(id, CREATOR);
  await s.wait();
  s.follow('ann', id);
  chain.takeOut(id, CREATOR); // every other token is still there
  await s.wait();
  chain.join(id, CREATOR);
  await s.wait();
  chain.takeOut(id, who(1));
  chain.takeOut(id, who(2));
  await s.wait();
  const [first, , second] = s.sent.map(({ body }) => body);
  assert.match(first, /creator of the token left .* nobody else can join/);
  assert.match(second, /not full any more\. You can join or leave until/);
});

test('what is not true any more is not sent: a server that slept, a chain that stands still', async (t) => {
  const s = setup(t), { chain } = s, id = chain.open();
  await s.wait();
  s.follow('ann', id);
  s.fill(id);
  chain.wait(2 * HOUR); // the last call is over before we look
  await s.wait();
  assert.deepEqual(s.titles(), []);

  const next = chain.open();
  await s.wait();
  s.follow('ann', next);
  s.fill(next);
  chain.wait(1);
  await s.indexer.round();
  chain.wait(200); // and now the node does not answer
  await s.push.round();
  assert.deepEqual(s.titles(), []);
  await s.wait();
  assert.equal(s.sent.length, 1);

  s.failWith = 503;
  const third = chain.open();
  await s.wait();
  s.follow('ann', third);
  s.fill(third);
  await s.wait();
  chain.takeOut(third, who(1)); // before the second try
  s.failWith = null;
  await s.wait(120);
  assert.deepEqual(s.titles().slice(2), ['ann: The PLUM room gathers again']);
});

test('what the visitor already sees is not told, short windows have no last hour', async (t) => {
  const s = setup(t), { chain } = s, id = chain.full({ ...USUAL, window: HOUR });
  await s.wait();
  s.follow('ann', String(id));
  await s.wait(2 * HOUR - 60);
  assert.deepEqual(s.titles(), []);
  const practice = chain.full(PRACTICE);
  await s.wait();
  s.follow('bob', practice);
  await s.wait(500);
  assert.deepEqual(s.titles(), ['bob: The PLUM room got no answer']);
  assert.throws(() => s.follow('bob', practice), { status: 409 });
});

test('the last wallet or the answer comes just before the end, and we have not read it yet', async (t) => {
  const s = setup(t), { chain } = s, id = chain.open({ ...USUAL, gather: DAY });
  for (let n = 1; n <= 9; n++) chain.join(id, who(n));
  await s.wait();
  s.follow('ann', id);
  await s.wait(DAY - 9); // to 4 seconds before the end
  chain.wait(2);
  chain.join(id, who(10));
  chain.wait(3);
  await s.push.round(); // before the indexer
  assert.deepEqual(s.titles(), []);
  s.follow('bob', id);
  await s.wait(1);
  assert.deepEqual(s.titles(), ['ann: Last call in the PLUM room', 'bob: Last call in the PLUM room']);

  chain.toCount(id);
  await s.wait(DAY - 4);
  s.sent.length = 0;
  chain.close(id);
  chain.answer(id, true);
  chain.wait(10);
  await s.push.round();
  assert.deepEqual(s.titles(), []);
  await s.wait(1);
  assert.deepEqual(s.titles(), ['ann: The PLUM room is locked', 'bob: The PLUM room is locked']);
});

test('invented addresses: there is an end for a network, and the last one is not tried again', async (t) => {
  const s = setup(t), { chain } = s, ids = [chain.open(), chain.open()];
  await s.wait();
  for (let n = 0; n < 100; n++) s.follow(`x${n}`, ids[0]);
  assert.throws(() => s.follow('x100', ids[0]), { status: 429 });
  s.follow('x1', ids[0]); // known
  s.push.follow({ subscription: browser('ann'), roomId: ids[0] }, 'other');
  s.failWith = 400;
  s.fill(ids[0]);
  await s.wait();
  assert.equal(s.sent.length, 101);
  await s.wait(600);
  assert.equal(s.sent.length, 101);

  for (let n = 101; n < 2_000; n++) s.store.run('INSERT INTO follows VALUES (?, ?, ?)', ids[0], `x${n}`, '{}');
  assert.throws(() => s.push.follow({ subscription: browser('bob'), roomId: ids[0] }, 'third'), { status: 503 });
  s.push.follow({ subscription: browser('bob'), roomId: ids[1] }, 'third');
});

test('a busy push service is tried again, a browser that left is forgotten', async (t) => {
  const s = setup(t), { chain } = s, id = chain.open();
  await s.wait();
  s.follow('ann', id);
  s.fill(id);
  s.failWith = 503;
  await s.wait();
  await s.wait();
  assert.equal(s.sent.length, 1, 'not again at once');
  s.failWith = null;
  await s.wait(61);
  await s.wait(300);
  assert.equal(s.sent.length, 2);
  const other = chain.open();
  await s.wait();
  s.follow('ann', other);
  s.failWith = 410;
  chain.takeOut(id, who(1));
  await s.wait();
  assert.equal(s.store.one('SELECT count(*) AS n FROM follows').n, 0, '410 ends every follow of this browser');
});

test('only real push services are ever contacted', async (t) => {
  const s = setup(t), roomId = s.chain.open();
  await s.wait();
  const bad = [
    null, 5, {}, { endpoint: 'nothing', keys }, { endpoint: 'http://fcm.googleapis.com/x', keys }, { endpoint: 'https://127.0.0.1/x', keys },
    { endpoint: 'https://evil.com/fcm.googleapis.com', keys }, { endpoint: 'https://fcm.googleapis.com.evil.com/x', keys },
    { endpoint: 'https://fcm.googleapis.com@evil.com/x', keys }, { endpoint: 'https://fcm.googleapis.com:8080/x', keys }, browser('x'.repeat(1_000)),
    { endpoint: browser('a').endpoint }, { endpoint: browser('a').endpoint, keys: { p256dh: 'AA', auth: keys.auth } },
  ];
  for (const subscription of bad) assert.throws(() => s.push.follow({ subscription, roomId }, 'net'), { status: 400 }, JSON.stringify(subscription));
  for (const endpoint of ['https://updates.push.services.mozilla.com/wpush/v2/x', 'https://web.push.apple.com/x', 'https://wns2-db5p.notify.windows.com/w/?token=x']) {
    s.push.follow({ subscription: { endpoint, keys }, roomId }, 'net');
  }
  for (const id of [undefined, 'x', 0, -1, 1.5]) assert.throws(() => s.follow('a', id), { status: 400 });
  assert.throws(() => s.follow('a', 99), { status: 404 });
});

test('the key pair is made once and kept', () => {
  const folder = mkdtempSync(join(tmpdir(), 'nobody-moves-'));
  try {
    const made = loadVapidKeys(folder, {});
    assert.match(made.publicKey, /^[\w-]{87}$/);
    assert.deepEqual(loadVapidKeys(folder, {}), made);
    assert.deepEqual(loadVapidKeys(folder, { VAPID_PUBLIC_KEY: 'a', VAPID_PRIVATE_KEY: 'b' }), { publicKey: 'a', privateKey: 'b' });
  } finally {
    rmSync(folder, { recursive: true });
  }
});
