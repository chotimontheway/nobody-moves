import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRACTICE } from '../shared/rules.js';
import { createHealth } from './health.js';
import { createIndexer } from './indexer.js';
import { M, emptyStore, fakeChain, useClock, who } from './testing.js';

test('health names what needs a person, and is well again after it', async (t) => {
  const chain = fakeChain(), store = emptyStore(), lines = useClock(t, chain), RICH = 10n ** 17n;
  const indexer = createIndexer({ client: chain.client, store }), up = { relayer: true }, tokens = { units: 5_000_000n * M, low: 300_000n * M };
  const wallets = [{ role: 'host', address: who(1) }, { role: 'runner', address: who(2) }, { role: 'bot', address: who(3) }];
  const health = createHealth({ store, client: chain.client, isRelayerUp: () => up.relayer, wallets, stock: async () => tokens });
  const wait = async (seconds) => { chain.wait(seconds); await indexer.round(); };
  for (const { address } of wallets) chain.gas[address] = RICH;

  const id = chain.full(PRACTICE, who(1));
  chain.full(PRACTICE); // of a stranger, who has to post the answer
  await wait(10);
  assert.equal(health.state().ok, false, 'not before the first look');
  await health.round();
  assert.deepEqual(health.state(), { ok: true, block: chain.block, blockTime: chain.time(), lagSeconds: 0, relayerOk: true, problems: [] });

  await wait(110 + 91);
  for (const { address } of wallets) chain.gas[address] = 10n ** 13n;
  up.relayer = false;
  tokens.units = 100_000n * M;
  store.setMeta('events', chain.block - 3_000);
  await health.round();
  await health.round();
  const { ok, problems } = health.state();
  assert.equal(ok, false);
  for (const words of [
    `The host ${who(1)} holds only 0.00001 tBNB`, `The runner ${who(2)} holds only`, `The bot ${who(3)} holds only`, 'only 100,000 test tokens',
    'Room 1 has waited for its answer for 1 minute', '3000 blocks behind', 'relayer',
  ]) assert.ok(problems.join(' ').includes(words), words);
  assert.equal(problems.length, 7);

  chain.close(id);
  chain.answer(id);
  await wait(10);
  for (const { address } of wallets) chain.gas[address] = RICH;
  up.relayer = true;
  tokens.units = 5_000_000n * M;
  await health.round();
  assert.equal(health.state().ok, true, health.state().problems.join());
  assert.deepEqual(lines.map((line) => line.split(':')[0]), ['all is well', 'ALARM', 'all is well'], 'one line for each change');

  t.mock.timers.setTime((chain.time() + 121) * 1000);
  assert.equal(health.state().ok, false, 'old data');
});

test('a room whose events never come is named', async (t) => {
  const chain = fakeChain(), store = emptyStore();
  useClock(t, chain);
  const indexer = createIndexer({ client: chain.client, store }), health = createHealth({ store, client: chain.client, isRelayerUp: () => true, wallets: [] });
  chain.silent = true;
  chain.open();
  for (let i = 0; i < 60; i++) { chain.wait(60); await indexer.round(); await indexer.repair(); }
  await health.round();
  assert.deepEqual(health.state().problems, ['Room 1 has events that no node gives us.']);
});
