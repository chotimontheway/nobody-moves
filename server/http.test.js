import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { OURS } from '../shared/addresses.js';
import { PRACTICE, USUAL } from '../shared/rules.js';
import { createAnswers } from './answers.js';
import { createApi, createLimiter, networkOf } from './http.js';
import { createIndexer } from './indexer.js';
import { Refused } from './rpc.js';
import { createSplit } from './split.js';
import { CREATOR, DAY, HOUR, ROOMS, SUPPLY, TOKEN, emptyStore, fakeChain, who } from './testing.js';

const SITE = 'https://site.test';
const chain = fakeChain(), store = emptyStore(), answers = createAnswers(store), indexer = createIndexer({ client: chain.client, store });
const got = [];
const push = { publicKey: 'the-key', follow: (body) => { got.push(['follow', body]); }, unfollow: (body) => { got.push(['unfollow', body]); } };
const practice = {
  state: async () => ({ roomId: 3, kitsLeft: 1, roomsLeft: 2, kit: { units: '5', gasWei: '6' } }),
  room: async (visitor) => { got.push(['room', visitor]); return { roomId: 3 }; },
  async kit(visitor, wallet) {
    got.push(['kit', visitor, wallet]);
    if (wallet === 'late') throw new Refused(429, 'A plain reason.');
    if (wallet === 'crash') throw new Error('secret detail');
    return { tx: '0x1', units: '5', gasWei: '6' };
  },
};
const servers = [];

function serve(options = {}) {
  const server = createApi({
    store, client: chain.client, past: (read) => read(chain.client), answers, splitOf: createSplit({ client: chain.client }), practice, push,
    health: { state: () => ({ ok: true, problems: [] }) }, origins: [SITE, 'http://localhost:5191'], trustProxy: false, ...options,
  });
  servers.push(server);
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    const base = `http://127.0.0.1:${server.address().port}`;
    resolve(async (path, options) => {
      const answer = await fetch(base + path, options);
      const text = await answer.text();
      return { status: answer.status, headers: answer.headers, body: text && JSON.parse(text) };
    });
  }));
}
const json = (body, method = 'POST') => ({ method, headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) });
const idsOf = ({ body }) => body.rooms.map(({ id }) => id);
const read = async () => { chain.wait(1); while (await indexer.round() && store.meta('events') < chain.block) chain.wait(1); };

let ask;
before(async () => {
  // 1 to 26 gather: 7 has the most in it, 5 and 9 have the same. 27 locked, 28 not enough, 29 locked to its end. 30 and 31 are for practice.
  for (let id = 1; id <= 26; id++) chain.open({ ...USUAL, gather: 7 * DAY });
  for (let id = 27; id <= 28; id++) chain.full();
  chain.full({ ...USUAL, lock: DAY });
  for (const [id, n] of [[7, 4], [5, 2], [9, 2]]) for (let i = 1; i <= n; i++) chain.join(id, who(i));
  chain.join(7, CREATOR);
  chain.toCount(27);
  for (const [id, locked] of [[27, true], [28, false], [29, true]]) { chain.close(id); chain.answer(id, locked); }
  chain.wait(DAY);
  chain.join(chain.open(PRACTICE), OURS.bots[0]);
  chain.full(PRACTICE);
  await read();
  ask = await serve();
});
after(() => servers.forEach((server) => server.close()));

test('open rooms: the fullest first, in pages without gaps, also when a room changes in between', async () => {
  const first = await ask('/v1/rooms?filter=open'), ids = idsOf(first);
  assert.equal(ids.length, 24);
  assert.deepEqual(ids.slice(0, 5), [7, 9, 5, 26, 25]);
  assert.deepEqual([first.body.contract, first.body.now], [ROOMS, store.head().time]);
  chain.join(1, who(1));
  await read();
  const second = await ask(`/v1/rooms?filter=open&cursor=${first.body.next}`);
  assert.deepEqual([idsOf(second), second.body.next], [[2], null], 'room 1 moved to an earlier page');
  assert.deepEqual(idsOf(await ask('/v1/rooms')).slice(0, 4), [7, 9, 5, 1], 'open is the usual list');
});

test('the other lists: the newest first', async () => {
  assert.deepEqual(idsOf(await ask('/v1/rooms?filter=locked')), [27]);
  assert.deepEqual((await ask('/v1/rooms?filter=over')).body.rooms.map(({ id, status }) => [id, status]), [[29, 'Unlocked'], [28, 'NotEnough']]);
  const all = await ask('/v1/rooms?filter=all'), rest = await ask(`/v1/rooms?filter=all&cursor=${all.body.next}`);
  assert.deepEqual([...idsOf(all), ...idsOf(rest)], Array.from({ length: 29 }, (_, i) => 29 - i));
  assert.deepEqual(idsOf(await ask('/v1/rooms?filter=all&practice=1')), [31, 30]);
  assert.deepEqual(idsOf(await ask(`/v1/rooms?filter=locked&token=${TOKEN.toLowerCase()}`)), [27]);
  assert.deepEqual(idsOf(await ask(`/v1/rooms?token=${who(1)}`)), []);
});

test('one room, with everything the page needs', async () => {
  const { body } = await ask('/v1/rooms/7');
  assert.deepEqual(Object.keys(body), ['contract', 'now', 'room', 'members', 'events', 'split']);
  assert.deepEqual(Object.keys(body.room), [
    'id', 'token', 'opener', 'openedAt', 'gatherEnd', 'leaveUntil', 'window', 'lock', 'goalBps', 'practice', 'answer', 'goal', 'full', 'cap', 'least', 'seat',
    'total', 'members', 'status', 'creatorUnits', 'fullTotal', 'fullMembers', 'answeredAt', 'onlyOurs']);
  for (const [id, onlyOurs] of [[7, false], [12, false], [30, true], [31, false]]) assert.equal((await ask(`/v1/rooms/${id}`)).body.room.onlyOurs, onlyOurs, `room ${id}`);
  assert.deepEqual(Object.keys(body.room.token), ['address', 'name', 'symbol', 'creator', 'supplyUnits', 'createdAt']);
  assert.deepEqual(Object.keys(body.members[0]), ['wallet', 'units', 'joinedAt', 'lastBallotAt', 'ballots', 'left']);
  assert.deepEqual(Object.keys(body.events[0]), ['kind', 'at', 'tx', 'wallet', 'units', 'data']);
  assert.equal(body.room.creatorUnits, body.room.cap);
  assert.equal(body.room.token.name, 'Plum <b>', 'raw, the page escapes it');
});

test('wallets and tokens', async () => {
  assert.deepEqual((await ask(`/v1/wallets/${who(1).toLowerCase()}`)).body.rooms.map(({ room }) => room.id), [31, 29, 28, 27, 9, 7, 5, 1]);
  assert.deepEqual((await ask(`/v1/wallets/${who(99)}`)).body.rooms, []);
  for (const q of ['', 'plu', '$PLUM', TOKEN, TOKEN.toLowerCase()]) assert.equal((await ask(`/v1/tokens?q=${encodeURIComponent(q)}`)).body.tokens.length, 1, q);
  for (const q of ["%25' OR 1=1", 'none', who(5)]) assert.deepEqual((await ask(`/v1/tokens?q=${q}`)).body.tokens, [], q);
  const { body } = await ask(`/v1/tokens/${TOKEN.toLowerCase()}`);
  assert.deepEqual(Object.keys(body), ['contract', 'now', 'token', 'split', 'rooms', 'record']);
  assert.deepEqual(body.record, { opened: 29, filled: 3, locked: 2, notEnough: 1, kept: 1 });
  assert.deepEqual([body.rooms.length, body.rooms[0].id, body.split.inRoom], [29, 29, '0']);
  assert.equal(Object.values(body.split).reduce((sum, units) => sum + BigInt(units), 0n), SUPPLY);
  assert.equal((await ask(`/v1/tokens/${who(5)}`)).status, 404);
});

test('a token without a room is looked up, as often as one visitor may', async () => {
  const empty = emptyStore();
  empty.setMeta('time', 1);
  const fresh = await serve({ store: empty, answers: createAnswers(empty), limit: createLimiter({ GET: 9, POST: 1, CHAIN: 2 }, () => 0) });
  const found = (await fresh(`/v1/tokens?q=${TOKEN}`)).body.tokens[0];
  assert.deepEqual(Object.keys(found), ['address', 'name', 'symbol', 'creator', 'supplyUnits', 'createdAt']);
  const { body } = await fresh(`/v1/tokens/${TOKEN}`);
  assert.deepEqual([Object.keys(body.token), body.rooms, body.record.opened], [Object.keys(found), [], 0]);
  assert.equal((await fresh(`/v1/tokens/${TOKEN}`)).status, 429);
});

test('a room has filled when its last call is over', async () => {
  const id = chain.full();
  await read();
  assert.equal((await ask(`/v1/tokens/${TOKEN}`)).body.record.filled, 3, 'somebody could still leave');
  chain.wait(HOUR);
  await read();
  assert.equal((await ask(`/v1/tokens/${TOKEN}`)).body.record.filled, 4);
  assert.equal((await ask(`/v1/rooms/${id}`)).body.room.fullMembers, 10);
});

test('fifty empty rooms do not push a used one off the page of its token', async () => {
  const chain = fakeChain(), store = emptyStore(), indexer = createIndexer({ client: chain.client, store });
  chain.join(chain.open(), who(1));
  chain.takeOut(1, who(1)); // used, also when nobody is in it now
  for (let i = 0; i < 60; i++) chain.open();
  chain.wait(1);
  await indexer.round();
  const { rooms, record } = createAnswers(store).tokenRooms(TOKEN);
  assert.deepEqual(rooms.map(({ id }) => id), [...Array.from({ length: 49 }, (_, i) => 61 - i), 1]);
  assert.equal(record.opened, 61);
});

test('bad addresses and bad input are refused in plain words', async () => {
  got.length = 0;
  const cases = [
    [404, '/v1/rooms/99'], [404, '/v1/rooms/0'], [404, '/v1/rooms/abc'], [404, '/v1/rooms/1.5'], [404, '/'], [404, '/v1/rooms/1/x'],
    [400, '/v1/rooms?filter=x'], [400, '/v1/rooms?filter=constructor'], [400, '/v1/rooms?cursor=1'], [400, "/v1/rooms?cursor=0.1'--"], [400, '/v1/rooms?token=1'],
    [400, '/v1/wallets/0x123-'], [400, '/v1/wallets/%E0%A4%A'], [400, '/v1/tokens/PLUM'],
    [405, '/v1/push/subscribe'], [405, '/v1/practice/room'], [405, '/v1/health', { method: 'DELETE' }],
    [400, '/v1/practice/kit', json('{')], [400, '/v1/practice/kit', json('[]')], [400, '/v1/practice/room', json('null')], [400, '/v1/push/subscribe', json('"x"')],
    [413, '/v1/practice/kit', json({ wallet: 'x'.repeat(4100) })],
  ];
  for (const [status, path, options] of cases) {
    const answer = await ask(path, options);
    assert.equal(answer.status, status, path);
    assert.match(answer.body.error, /^[A-Z][^<>{}]+\.$/, path);
  }
  assert.equal(got.length, 0, 'nothing of this reached the services');
});

test('practice and notices reach their service, and errors do not leak', async (t) => {
  t.mock.method(console, 'log', () => {});
  got.length = 0;
  assert.deepEqual((await ask('/v1/practice')).body, { contract: ROOMS, now: store.head().time, roomId: 3, kitsLeft: 1, roomsLeft: 2, kit: { units: '5', gasWei: '6' } });
  assert.deepEqual((await ask('/v1/practice/room', json({}))).body, { contract: ROOMS, roomId: 3 });
  assert.equal((await ask('/v1/practice/kit', json({ wallet: who(1) }))).body.tx, '0x1');
  const subscribed = await ask('/v1/push/subscribe', json({ roomId: 1 }));
  assert.deepEqual([subscribed.status, subscribed.body], [204, '']);
  assert.equal((await ask('/v1/push/subscribe', json({ roomId: 1 }, 'DELETE'))).status, 204);
  assert.deepEqual(got.map(([name]) => name), ['room', 'kit', 'follow', 'unfollow']);
  assert.deepEqual(got[1], ['kit', '127.0.0.1', who(1)]);
  const late = await ask('/v1/practice/kit', json({ wallet: 'late' }));
  assert.deepEqual([late.status, late.body], [429, { error: 'A plain reason.' }]);
  const crash = await ask('/v1/practice/kit', json({ wallet: 'crash' }));
  assert.equal(crash.status, 502);
  assert.doesNotMatch(crash.body.error, /secret/);
  assert.equal((await ask('/v1/push/key')).body.key, 'the-key');
});

test('only our own pages may read the answers in a browser', async () => {
  const from = async (origin) => (await ask('/v1/health', { headers: { origin } })).headers.get('access-control-allow-origin');
  assert.equal(await from(SITE), SITE);
  assert.equal(await from('http://localhost:5191'), 'http://localhost:5191');
  assert.equal(await from('https://evil.test'), null);
  const preflight = await ask('/v1/push/subscribe', { method: 'OPTIONS', headers: { origin: SITE, 'access-control-request-method': 'DELETE' } });
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get('access-control-allow-methods'), /DELETE/);
  assert.equal(preflight.headers.get('access-control-allow-headers'), 'content-type');
});

test('another page cannot make its visitors use up the kits', async () => {
  got.length = 0;
  const body = JSON.stringify({ wallet: who(1) }), send = (headers) => ask('/v1/practice/kit', { method: 'POST', body, headers }).then(({ status }) => status);
  assert.equal(await send({ origin: 'https://evil.test', 'content-type': 'text/plain' }), 403);
  assert.equal(await send({ origin: 'null', 'content-type': 'application/json' }), 403);
  assert.equal(await send({ 'content-type': 'text/plain' }), 415);
  assert.equal(got.length, 0);
  assert.equal(await send({ origin: SITE, 'content-type': 'application/json' }), 200);
});

test('looking at many rooms: the node is asked as often as one visitor may, the rooms still come', async () => {
  let reads = 0;
  const limited = await serve({
    limit: createLimiter({ GET: 99, POST: 1, CHAIN: 3 }, () => 0),
    splitOf: createSplit({ client: { ...chain.client, multicall: (question) => { reads++; return chain.client.multicall(question); } } }),
  });
  const splits = [];
  for (let id = 1; id <= 10; id++) splits.push((await limited(`/v1/rooms/${id}`)).body.split);
  assert.deepEqual([splits.filter(Boolean).length, splits.length, reads], [3, 10, 3]);
  assert.ok((await limited('/v1/rooms/1')).body.split, 'what is known costs nothing');
});

test('a room with a long history: the newest events, in their order', async () => {
  const id = chain.open();
  chain.join(id, who(1));
  for (let i = 0; i < 600; i++) chain.vote(id, who(1));
  chain.takeOut(id, who(1));
  await read();
  const { events, members } = (await ask(`/v1/rooms/${id}`)).body;
  assert.deepEqual([events.length, events[0].kind, events.at(-1).kind, members[0].ballots], [500, 'ballot', 'left', 601]);
});

test('too many requests are stopped for one visitor only', async () => {
  let now = 0;
  const limited = await serve({ trustProxy: true, limit: createLimiter({ GET: 2, POST: 1, CHAIN: 1 }, () => now) });
  const from = async (forwarded, options) => (await limited('/v1/health', { ...options, headers: { 'x-forwarded-for': forwarded } })).status;
  assert.deepEqual([await from('1.1.1.1'), await from('1.1.1.1'), await from('1.1.1.1')], [200, 200, 429]);
  assert.equal(await from('2.2.2.2'), 200);
  assert.equal(await from('9.9.9.9, 1.1.1.1'), 429, 'an invented first entry does not help');
  assert.equal(await from('1.1.1.1', { method: 'POST' }), 405, 'writing has its own limit');
  assert.equal(await from('1.1.1.1', { method: 'DELETE' }), 429);
  now = 60_000;
  assert.equal(await from('1.1.1.1'), 200);

  const direct = await serve({ limit: createLimiter({ GET: 1, POST: 1 }, () => 0) });
  assert.equal((await direct('/v1/health', { headers: { 'x-forwarded-for': '1.1.1.1' } })).status, 200);
  assert.equal((await direct('/v1/health', { headers: { 'x-forwarded-for': '2.2.2.2' } })).status, 429, 'without our proxy the header means nothing');
});

test('a whole IPv6 network is one visitor', () => {
  assert.equal(networkOf('2001:db8:1:2:3:4:5:6'), '2001:db8:1:2');
  assert.equal(networkOf('2001:db8:1:2::9'), networkOf('2001:0db8:0001:0002:ffff::'));
  assert.notEqual(networkOf('2001:db8:1:3::9'), networkOf('2001:db8:1:2::9'));
  assert.equal(networkOf('2001:db8:1:2::9', 3), networkOf('2001:db8:1:3::9', 3), 'and for a whole day its /48 is one');
  assert.equal(networkOf('::1'), '0:0:0:0');
  assert.equal(networkOf('203.0.113.9'), '203.0.113.9');
  assert.equal(networkOf('::ffff:203.0.113.9'), '::ffff:203.0.113.9');
});

test('before the first read of the chain nothing is claimed', async () => {
  const empty = emptyStore();
  const early = await serve({ store: empty, answers: createAnswers(empty) });
  for (const path of ['/v1/health', '/v1/rooms', '/v1/rooms/1', '/v1/practice']) assert.equal((await early(path)).status, 503);
});
