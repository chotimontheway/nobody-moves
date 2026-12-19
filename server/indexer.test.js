import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRACTICE, USUAL } from '../shared/rules.js';
import { statusAt } from '../shared/status.js';
import { createAnswers } from './answers.js';
import { createIndexer } from './indexer.js';
import { PHASE } from './store.js';
import { CREATOR, DAY, HOUR, M, OPENER, START, T0, emptyStore, fakeChain, who } from './testing.js';

const CAP = 15_000_000n * M, FULL = 150_000_000n * M; // of a usual room

function setup(chain = fakeChain(), store = emptyStore()) {
  const start = () => createIndexer({ client: chain.client, store });
  const s = { chain, store, start, indexer: start(), answers: createAnswers(store) };
  /** Lets some seconds pass, then reads what is new. */
  s.read = async (seconds = 1) => {
    chain.wait(seconds);
    while (await s.indexer.round() && store.meta('events') < chain.block) chain.block++; // a long gap takes several rounds
    await s.indexer.repair();
  };
  s.room = (id) => s.answers.room(id).room;
  s.member = (id, wallet) => ({ ...s.answers.room(id).members.find((member) => member.wallet === wallet) });
  s.kinds = (id) => s.answers.room(id).events.map(({ kind }) => kind);
  s.isWhole = (id) => s.store.one('SELECT whole FROM rooms WHERE id = ?', id).whole === 1;
  return s;
}

test('a room through its whole life, as the contract says it', async () => {
  const { chain, read, room, kinds, member, answers } = setup();
  const id = chain.open();
  await read();
  const { token, ...first } = room(id);
  assert.deepEqual(token, { address: token.address, name: 'Plum <b>', symbol: 'PLUM', creator: CREATOR, supplyUnits: String(1_000_000_000n * M), createdAt: T0 });
  assert.deepEqual(first, {
    id, opener: OPENER, openedAt: T0, gatherEnd: T0 + 3 * DAY, leaveUntil: 0, window: 12 * HOUR, lock: 7 * DAY, goalBps: 1000, practice: false, answer: 0,
    goal: String(100_000_000n * M), full: String(FULL), cap: String(CAP), least: String(150_000n * M), seat: '0',
    total: '0', members: 0, status: 'Gathering', creatorUnits: '0', fullTotal: null, fullMembers: null, answeredAt: null, onlyOurs: false,
  });
  for (let n = 1; n <= 10; n++) chain.join(id, who(n));
  const fullAt = chain.time();
  await read();
  assert.deepEqual([room(id).status, room(id).leaveUntil, room(id).fullTotal], ['LastCall', fullAt + HOUR, null]);
  await read(HOUR);
  assert.deepEqual([room(id).status, room(id).fullTotal, room(id).fullMembers], ['Deciding', String(FULL), 10]);
  chain.wait(1);
  chain.vote(id, who(1));
  const votedAt = chain.time();
  chain.toCount(id);
  await read(0);
  assert.equal(room(id).status, 'Counting');
  chain.close(id);
  chain.answer(id, true);
  await read();
  assert.deepEqual([room(id).status, room(id).answeredAt], ['Locked', chain.time() - 1]);
  await read(7 * DAY);
  assert.equal(room(id).status, 'Unlocked');
  for (let n = 1; n <= 9; n++) chain.takeOut(id, who(n));
  await read();
  assert.deepEqual([room(id).total, room(id).members, room(id).fullTotal, room(id).fullMembers], [String(CAP), 1, String(FULL), 10]);
  assert.deepEqual(member(id, who(1)), { wallet: who(1), units: String(CAP), joinedAt: T0 + 1, lastBallotAt: votedAt, ballots: 2, left: chain.time() - 1 });
  assert.deepEqual(kinds(id), ['opened', ...Array(10).fill('joined'), 'full', 'ballot', 'counting', 'answered', ...Array(9).fill('takenOut')]);
  const { tx, at, ...joined } = answers.room(id).events[1];
  assert.deepEqual(joined, { kind: 'joined', wallet: who(1), units: String(CAP), data: { holds: String(CAP), total: String(CAP) } });
  assert.deepEqual(answers.room(id).events.find(({ kind }) => kind === 'answered').data, { locked: true });
});

test('reopened, all in one block and one transaction, and one wallet that comes and goes', async () => {
  const { chain, read, room, kinds, member, answers, isWhole } = setup();
  const id = chain.open();
  for (let n = 1; n <= 9; n++) chain.join(id, who(n));
  chain.join(id, who(10), CAP / 2n);
  await read(); // not full
  chain.tx = 99;
  chain.join(id, who(10), CAP / 2n); // full
  chain.takeOut(id, who(10)); // and again not
  chain.join(id, who(10), CAP);
  chain.takeOut(id, who(3));
  chain.tx = null;
  await read();
  assert.deepEqual(kinds(id).slice(11), ['joined', 'full', 'left', 'reopened', 'joined', 'full', 'left', 'reopened']);
  assert.equal(new Set(answers.room(id).events.slice(11).map(({ tx }) => tx)).size, 1);
  assert.deepEqual([room(id).status, room(id).members, room(id).total, room(id).leaveUntil], ['Gathering', 9, String(FULL - CAP), 0]);
  assert.deepEqual(member(id, who(10)), { wallet: who(10), units: String(CAP), joinedAt: T0, lastBallotAt: chain.time() - 1, ballots: 3, left: null });
  assert.equal(member(id, who(3)).left, chain.time() - 1);
  assert.equal(answers.room(id).members.length, 10, 'one member each, in the order they came');
  assert.equal(answers.room(id).members[2].wallet, who(3));
  assert.deepEqual(answers.wallet(who(3).toLowerCase()).rooms.map(({ room, units, left }) => [room.id, units, left]), [[id, String(CAP), chain.time() - 1]]);

  chain.join(id, who(3), CAP / 3n);
  await read();
  assert.deepEqual([member(id, who(3)).left, member(id, who(3)).units], [null, String(CAP / 3n)], 'back with less');
  assert.ok(isWhole(id));
  await read(3 * DAY);
  assert.deepEqual([room(id).status, room(id).fullTotal], ['NotFull', null], 'it was full, but not when a last call ended');
});

test('the seat of the creator', async () => {
  const { chain, read, room } = setup();
  const id = chain.full({ ...USUAL, creatorSeat: true });
  await read();
  assert.deepEqual([room(id).status, room(id).creatorUnits, room(id).seat], ['Gathering', '0', String(10_000_000n * M)]);
  chain.join(id, CREATOR, 10_000_000n * M);
  await read();
  assert.deepEqual([room(id).status, room(id).creatorUnits], ['LastCall', room(id).seat]);
  chain.takeOut(id, CREATOR);
  await read();
  assert.deepEqual([room(id).status, room(id).creatorUnits], ['Gathering', '0']);
});

test('a server that slept through everything still knows what the room was', async () => {
  const { chain, read, room, kinds } = setup();
  const id = chain.full();
  await read();
  chain.wait(HOUR);
  chain.toCount(id);
  chain.close(id);
  chain.answer(id, false);
  for (let n = 1; n <= 4; n++) chain.takeOut(id, who(n));
  await read(60);
  assert.deepEqual([room(id).status, room(id).members, room(id).fullTotal, room(id).fullMembers], ['NotEnough', 6, String(FULL), 10]);
  for (let n = 5; n <= 10; n++) chain.takeOut(id, who(n));
  await read();
  assert.deepEqual([room(id).members, room(id).fullMembers], [0, 10], 'a room that is over is read again after an event');
  assert.equal(kinds(id).filter((kind) => kind === 'takenOut').length, 10);
});

test('a restart in the middle of a long gap goes on where it stopped', async () => {
  const s = setup();
  const id = s.chain.open();
  s.chain.wait(30_000);
  s.chain.join(id, who(1));
  s.chain.wait(30_000);
  const { getLogs } = s.chain.client;
  let left = 5; // the node dies after some ranges
  s.chain.client.getLogs = (query) => { if (left-- <= 0) throw new Error('the node is down'); return getLogs(query); };
  await assert.rejects(s.read());
  const saved = s.store.meta('events');
  assert.ok(saved > START && saved < s.chain.block);
  assert.equal(s.room(id).members, 1, 'the state does not wait for the events');

  s.chain.client.getLogs = getLogs;
  s.chain.reads = 0;
  s.indexer = s.start();
  await s.read();
  assert.equal(s.store.meta('events'), s.chain.block);
  assert.ok(s.chain.reads < 12, 'it did not begin again');
  assert.deepEqual(s.kinds(id), ['opened', 'joined']);
  assert.ok(s.isWhole(id));
});

test('nobody ever sees a room that does not fit its members', async () => {
  const { chain, indexer, answers, read } = setup();
  const id = chain.open({ ...USUAL, gather: DAY });
  await read();
  const look = () => {
    const { room, members } = answers.room(id), inside = members.filter(({ left }) => left === null);
    assert.deepEqual([inside.length, inside.reduce((sum, { units }) => sum + BigInt(units), 0n)], [room.members, BigInt(room.total)]);
    return room.members;
  };
  for (const name of ['getLogs', 'multicall', 'getBlock', 'readContract']) { // a visitor asks while each request is on its way
    const ask = chain.client[name];
    chain.client[name] = async (question) => { const answer = await ask(question); look(); return answer; };
  }
  for (let n = 1; n <= 5; n++) { chain.join(id, who(n)); chain.wait(1); await indexer.round(); assert.equal(look(), n); }
  await read(DAY);
  for (let n = 1; n <= 5; n++) { chain.takeOut(id, who(n)); chain.wait(1); await indexer.round(); assert.equal(look(), 5 - n); }
});

test('when the events cannot be read the room is saved all the same', async () => {
  const { chain, indexer, room, read } = setup();
  const id = chain.open();
  await read();
  const { getLogs } = chain.client;
  chain.client.getLogs = async () => { throw new Error('too many requests'); };
  chain.join(id, who(1));
  chain.wait(1);
  await assert.rejects(indexer.round());
  assert.equal(room(id).members, 1);
  chain.client.getLogs = getLogs;
});

test('events that are read twice are stored once', async () => {
  const { chain, read, store, kinds, member } = setup();
  const id = chain.open();
  chain.join(id, who(1));
  for (let i = 0; i < 4; i++) await read(); // all inside the part that is read again each time
  store.setMeta('events', START - 1);
  await read();
  assert.deepEqual(kinds(id), ['opened', 'joined']);
  assert.equal(member(id, who(1)).ballots, 1);
});

test('a node that answers with nothing: the state says that events are missing, and they are read again', async (t) => {
  t.mock.method(console, 'log', () => {});
  const { chain, read, room, kinds, isWhole, store } = setup();
  const before = chain.open();
  await read();
  chain.silent = true;
  chain.wait(300);
  const id = chain.full();
  chain.join(before, who(1));
  await read();
  assert.deepEqual([room(id).status, room(id).members, room(id).opener, room(id).openedAt], ['LastCall', 10, null, null]);
  assert.ok(!isWhole(id) && !isWhole(before));
  await read(1_000); // looks once more, and gets nothing again
  chain.silent = false;
  for (let i = 0; i < 4; i++) await read(1_000); // far enough that the normal overlap does not reach it
  assert.deepEqual(kinds(id), ['opened', ...Array(10).fill('joined'), 'full']);
  assert.ok(isWhole(id) && isWhole(before));
  assert.equal(store.meta('rewindPause'), 60);
});

test('while old events are read again, new rooms and deposits show at once', async (t) => {
  t.mock.method(console, 'log', () => {});
  const { chain, store, indexer, kinds, member, isWhole } = setup();
  const old = chain.open({ ...USUAL, gather: 7 * DAY });
  chain.wait(1);
  await indexer.round();
  await indexer.repair();
  chain.wait(300);
  chain.join(old, who(1));
  const [missed] = chain.logs.splice(1, 1);
  chain.wait(300);
  await indexer.round();
  assert.ok(!isWhole(old) && store.meta('again') !== null);
  chain.logs.splice(1, 0, missed);
  const id = chain.open();
  chain.join(id, who(2));
  chain.wait(1);
  await indexer.round(); // and the old ones are not there yet
  assert.deepEqual([kinds(old), kinds(id), member(id, who(2)).units], [['opened'], ['opened', 'joined'], String(CAP)]);
  await indexer.repair();
  chain.wait(1);
  await indexer.round();
  assert.deepEqual(kinds(old), ['opened', 'joined']);
  assert.ok(isWhole(old) && store.meta('again') === null);
});

test('a ballot that the node left out is found, although no number shows that it is missing', async () => {
  const { chain, read, kinds, isWhole } = setup();
  const id = chain.open();
  chain.join(id, who(1));
  await read();
  chain.silent = true;
  chain.vote(id, who(1));
  await read(300);
  chain.silent = false;
  await read();
  assert.ok(isWhole(id) && kinds(id).length === 2);
  await read(600);
  assert.deepEqual(kinds(id), ['opened', 'joined', 'ballot']);
});

test('events that never come are asked for less and less often', async (t) => {
  const lines = [];
  t.mock.method(console, 'log', (...parts) => lines.push(parts));
  const { chain, read } = setup();
  chain.silent = true;
  chain.open({ ...USUAL, gather: 7 * DAY });
  for (let i = 0; i < 24 * 60; i++) await read(60);
  assert.ok(lines.length >= 8 && lines.length <= 14, `${lines.length} times in a day`);
});

test('a ballot or a farewell whose deposit the node left out does not break anything', async (t) => {
  t.mock.method(console, 'log', () => {});
  const { chain, read, answers, isWhole } = setup();
  const id = chain.open();
  chain.join(id, who(1));
  chain.vote(id, who(1));
  const [hidden] = chain.logs.splice(1, 1);
  await read();
  assert.deepEqual(answers.room(id).members, []);
  chain.logs.splice(1, 0, hidden);
  await read(61);
  await read();
  assert.equal(answers.room(id).members[0].ballots, 2, 'an event that came late stands in its place');
  assert.ok(isWhole(id));
});

test('a dead node changes nothing that is stored, and a machine behind it cannot turn the clock back', async () => {
  const { chain, read, room, indexer, store } = setup();
  const id = chain.open();
  await read(100);
  chain.down = true;
  await assert.rejects(read());
  assert.equal(room(id).status, 'Gathering');
  chain.down = false;
  await read();
  const { block } = store.head();
  chain.block -= 50;
  assert.equal(await indexer.round(), false);
  assert.equal(store.head().block, block);
});

test('it looks more often while somebody is probably watching', async () => {
  const { chain, read, indexer } = setup();
  await read();
  assert.equal(indexer.isBusy(), false);
  chain.open();
  await read();
  assert.equal(indexer.isBusy(), true);
  await read(200);
  assert.equal(indexer.isBusy(), false);
  chain.open(PRACTICE);
  await read(200);
  assert.equal(indexer.isBusy(), true);
  await read(1_800);
  assert.equal(indexer.isBusy(), false);
});

test('the phase in the database is the status of shared/status.js', async (t) => {
  t.mock.method(console, 'log', () => {}); // answers without their event
  const { chain, store, read } = setup();
  for (const terms of [USUAL, PRACTICE]) {
    chain.open(terms);
    for (const answer of [null, true, false]) {
      const id = chain.full(terms);
      const { block } = chain;
      chain.toCount(id);
      if (answer !== null) chain.rooms[id - 1].answer = answer ? 1 : 2;
      chain.block = block;
    }
  }
  await read();
  const PHASES = { Gathering: 'open', LastCall: 'open', Deciding: 'open', Counting: 'open', Locked: 'locked', Unlocked: 'over', NotEnough: 'over', NotFull: 'over', NoAnswer: 'over' };
  for (const [i, room] of chain.rooms.entries()) {
    const decide = room.leaveUntil + room.window;
    const moments = room.leaveUntil ? [decide, decide + room.lock, decide + DAY] : [room.gatherEnd];
    if (room.answer === 0 && room.leaveUntil) moments.push(room.leaveUntil);
    for (const now of moments.flatMap((at) => [at - 1, at]).filter((at) => !room.answer || at >= decide)) {
      const { phase } = store.one(`SELECT ${PHASE} AS phase FROM rooms WHERE id = ?2`, now, i + 1);
      assert.equal(phase, PHASES[statusAt(room, now)], `room ${i + 1} at ${now - T0}`);
    }
  }
});
