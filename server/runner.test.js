import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRACTICE } from '../shared/rules.js';
import { createIndexer } from './indexer.js';
import { createRunner } from './runner.js';
import { DAY, HOUR, OPENER, emptyStore, fakeChain, useClock, who } from './testing.js';

function setup(t) {
  const chain = fakeChain(), asked = [], lines = useClock(t, chain);
  /** One server with its own database, its own wallet and its own view of Zama. */
  const server = (address) => {
    const store = emptyStore(), indexer = createIndexer({ client: chain.client, store }), wallet = chain.wallet(address);
    const s = {
      wallet, indexer,
      zama: async () => ({ enough: true, proof: '0x01' }),
      restart: () => { s.runner = createRunner({ client: chain.client, store, wallet, host: OPENER, reveal: (handle) => { asked.push(handle); return s.zama(handle); } }); },
      did: () => wallet.sent.map(([name]) => name),
      async round() { await indexer.round(); await s.runner.round(); },
    };
    s.restart();
    return s;
  };
  return { chain, asked, lines, server };
}

test('the count starts and the answer is posted in the first second, once', async (t) => {
  const { chain, asked, server } = setup(t), one = server(who(50));
  const id = chain.full(PRACTICE);
  await one.round();
  chain.wait(30 + 89); // nothing is read from the chain in between
  await one.runner.round();
  assert.deepEqual(one.did(), []);
  chain.wait(1);
  await one.runner.round();
  assert.deepEqual(one.wallet.sent, [['close', 1n], ['postAnswer', 1n, true, '0x01']]);
  assert.equal(chain.status(id), 'Locked');
  for (let i = 0; i < 40; i++) { chain.wait(1); await one.round(); }
  assert.equal(one.wallet.sent.length, 2);
  assert.equal(asked.length, 1);
});

test('a crowd that left is settled first, twenty at a time', async (t) => {
  const { chain, server } = setup(t), one = server(who(50));
  const id = chain.full(PRACTICE);
  chain.left[id - 1] = 65;
  await one.round();
  chain.wait(120);
  await one.round();
  assert.deepEqual(one.did(), ['settle', 'settle', 'settle', 'close', 'postAnswer']);
});

test('a room that gathered again and filled up later is not answered too early', async (t) => {
  const { chain, server } = setup(t), one = server(who(50));
  const id = chain.full(PRACTICE);
  await one.round(); // knows the first last call
  chain.wait(20);
  chain.takeOut(id, who(3));
  chain.wait(40);
  chain.join(id, who(3));
  chain.wait(60); // the first plan says now
  await one.runner.round();
  assert.deepEqual(one.did(), []);
  chain.toCount(id);
  await one.round();
  assert.deepEqual(one.did(), ['close', 'postAnswer']);
});

test('two servers at the same time: one wins, the other one stops', async (t) => {
  const { chain, server, lines } = setup(t), one = server(who(50)), two = server(who(51));
  chain.full(PRACTICE);
  await Promise.all([one.round(), two.round()]);
  chain.wait(120);
  for (let i = 0; i < 30; i++) { chain.wait(1); await Promise.all([one.round(), two.round()]); }
  const all = [...one.did(), ...two.did()];
  assert.deepEqual(all.toSorted(), ['close', 'postAnswer']);
  assert.deepEqual(lines.filter((line) => line.includes('no answer')), [], 'and that is no error');
});

test('a stop between the count and the answer', async (t) => {
  const { chain, server } = setup(t), one = server(who(50));
  const id = chain.full(PRACTICE);
  one.zama = async () => { throw new Error('not ready'); };
  await one.round();
  chain.wait(120);
  await one.round();
  assert.deepEqual(one.did(), ['close']);
  one.restart();
  one.zama = async () => ({ enough: false, proof: '0x02' });
  chain.wait(1);
  await one.round();
  assert.deepEqual(one.wallet.sent.slice(1), [['postAnswer', 1n, false, '0x02']]);
  assert.equal(chain.status(id), 'NotEnough');
});

test('Zama is slow: quick first, then slower, and never when an answer does not count any more', async (t) => {
  const { chain, asked, server } = setup(t), one = server(who(50));
  one.zama = async () => { throw new Error('not ready'); };
  const id = chain.full();
  await one.round();
  chain.toCount(id);
  for (let i = 0; i < 60; i++) { await one.round(); chain.wait(1); }
  assert.ok(asked.length >= 25 && asked.length <= 31, `${asked.length} questions in the first minute`);
  asked.length = 0;
  for (let i = 0; i < 360; i++) { chain.wait(10); await one.round(); }
  assert.ok(asked.length >= 8 && asked.length <= 30, `${asked.length} questions in the next hour`);
  chain.wait(DAY - HOUR);
  asked.length = 0;
  await one.round();
  assert.equal(chain.status(id), 'NoAnswer');
  assert.equal(asked.length, 0);
});

test('a room that hangs does not hold up the next one, and rooms that nobody filled cost nothing', async (t) => {
  const { chain, server } = setup(t), one = server(who(50));
  chain.open(PRACTICE);
  chain.full(PRACTICE);
  await one.round();
  chain.wait(60);
  chain.full(PRACTICE);
  await one.round();
  one.zama = () => new Promise(() => {});
  chain.wait(60);
  one.runner.round();
  await new Promise(setImmediate);
  one.zama = async () => ({ enough: true, proof: '0x01' });
  chain.wait(60);
  one.runner.round();
  await new Promise(setImmediate);
  assert.deepEqual(one.wallet.sent.map(([name, id]) => `${name} ${id}`), ['close 2', 'close 3', 'postAnswer 3']);
  chain.wait(1_800);
  await one.indexer.round();
  one.runner.round();
  assert.equal(one.wallet.sent.length, 3);
});

test('practice rooms of strangers are theirs to answer, real rooms never', async (t) => {
  const { chain, server } = setup(t), one = server(who(50));
  chain.full(PRACTICE, who(60));
  const real = chain.full(undefined, who(60));
  await one.round();
  chain.wait(120);
  await one.round();
  assert.deepEqual(one.did(), []);
  chain.toCount(real);
  await one.round();
  assert.deepEqual(one.wallet.sent.map(([name, id]) => `${name} ${id}`), [`close ${real}`, `postAnswer ${real}`]);
});
