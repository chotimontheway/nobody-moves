import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAnswers } from './answers.js';
import { HISTORY_CHUNK, historyClients, isForgotten, pastReader } from './history.js';
import { createIndexer } from './indexer.js';
import { START, emptyStore, fakeChain, who } from './testing.js';

const KEPT = 10_000; // blocks that the first node still has
const pruned = () => Object.assign(new Error('RPC Request failed.'), { details: 'pruned history unavailable: requested 1' });

/** The same chain behind two nodes: one forgets, the other takes only small ranges. The first behaves as the real one did. */
function twoNodes(t) {
  const lines = [], chain = fakeChain(), store = emptyStore(), full = { ...chain.client }, used = { history: 0, down: false };
  t.mock.method(console, 'log', (...parts) => lines.push(parts.slice(1).join(' ')));
  const recent = (block) => { if (block !== undefined && Number(block) < chain.block - KEPT) throw pruned(); };
  const client = {
    ...full,
    getBlock: async (query = {}) => { recent(query.blockNumber); return full.getBlock(query); },
    getLogs: async (query) => {
      const found = await full.getLogs(query);
      return found.filter((entry) => Number(entry.blockNumber) >= chain.block - KEPT); // and says nothing about the rest
    },
  };
  const ask = () => { used.history++; if (used.down) throw new Error('busy'); };
  const history = {
    ...full,
    getBlock: async (query) => { ask(); return full.getBlock(query); },
    getLogs: async (query) => {
      ask();
      assert.ok(query.toBlock - query.fromBlock < HISTORY_CHUNK, 'never more than it allows');
      return full.getLogs(query);
    },
  };
  const indexer = createIndexer({ client, history, store });
  const read = async (seconds = 1) => { chain.wait(seconds); await indexer.round(); await indexer.repair(); };
  return { chain, store, used, lines, read, indexer, answers: createAnswers(store) };
}

test('only an answer about a forgotten block goes to the second node', async () => {
  for (const text of ['pruned history unavailable: requested 5', 'missing trie node abc', 'Unknown state. First available state is 1', 'historical state abc is not available']) {
    assert.ok(isForgotten(new Error(text)), text);
  }
  const past = pastReader('ours', 'second');
  assert.equal(await past(async (node) => { if (node === 'ours') throw pruned(); return node; }), 'second');
  await assert.rejects(past(async () => { throw new Error('the node is down'); }), /down/);
  await assert.rejects(pastReader('ours')(async () => { throw pruned(); }), /RPC/, 'without a second node');
});

test('a server that was away for long reads the gap from the second node, in small pieces', async (t) => {
  const { chain, used, read, answers } = twoNodes(t);
  const id = chain.open();
  chain.join(id, who(1));
  chain.wait(13_000);
  await read();
  assert.equal(answers.room(id).room.members, 1, 'the state does not wait for the history');
  await read();
  assert.deepEqual(answers.room(id).events.map(({ kind }) => kind), ['opened', 'joined']);
  const before = used.history;
  await read();
  assert.equal(used.history, before, 'our own node is enough again');
});

test('events that the first node once left out are found later with the second one', async (t) => {
  const { chain, store, used, lines, read, answers } = twoNodes(t);
  const old = chain.open();
  await read();
  chain.silent = true;
  chain.wait(500);
  const id = chain.open();
  await read(500);
  assert.deepEqual(answers.room(id).events, []);
  chain.silent = false;
  await read(30_000);
  for (let i = 0; i < 12; i++) await read(60);
  assert.ok(lines.some((line) => line.startsWith(`events are missing for room ${id}`)));
  assert.deepEqual(answers.room(id).events.map(({ kind }) => kind), ['opened']);
  assert.ok(used.history > 0);
  assert.equal(store.one('SELECT count(*) AS n FROM events WHERE room_id = ?', old).n, 1, 'nothing twice');
});

test('the age of a token from an old block, and what happens when no node tells it', async (t) => {
  const { chain, store, used, read, indexer, answers } = twoNodes(t);
  chain.wait(20_000);
  store.setMeta('events', chain.block);
  used.down = true;
  const id = chain.open();
  await read();
  assert.deepEqual([answers.room(id).room.status, answers.room(id).room.token.createdAt], ['Gathering', null], 'it holds back nothing else');
  used.down = false;
  await indexer.findAges();
  await read();
  assert.equal(answers.room(id).room.token.createdAt, chain.time(START));
});

test('visitors cannot fill the line of our own questions', async (t) => {
  const answer = async () => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x1' }), { headers: { 'content-type': 'application/json' } });
  t.mock.method(globalThis, 'fetch', answer);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
  const { ours, visitors } = historyClients('http://127.0.0.1:1');
  const ask = (client) => { const asked = { done: null }; client.transport.request({ method: 'eth_chainId' }, { retryCount: 0 }).then(() => { asked.done = true; }, () => { asked.done = false; }); return asked; };
  const many = Array.from({ length: 10 }, () => ask(visitors)), own = ask(ours);
  for (let i = 0; i < 40; i++) { t.mock.timers.tick(500); await new Promise((done) => setImmediate(done)); }
  assert.deepEqual([many.filter(({ done }) => done).length, many.filter(({ done }) => done === false).length], [4, 6]);
  assert.equal(own.done, true);
});
