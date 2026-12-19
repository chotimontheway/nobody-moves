import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSplit } from './split.js';
import { CREATOR, M, ROOMS, SUPPLY, TOKEN, VAULT, fakeChain, who } from './testing.js';

const token = { address: TOKEN, creator: CREATOR, vault: VAULT, supplyUnits: String(SUPPLY) }, WEI = 10n ** 12n;
const sum = (split) => Object.values(split).reduce((total, units) => total + BigInt(units), 0n);

test('the parts always add up to the supply, and one read serves everybody for 20 seconds', async () => {
  const chain = fakeChain(), { multicall } = chain.client;
  let clock = 0, reads = 0;
  chain.client.multicall = (question) => { reads++; return multicall(question); };
  const splitOf = createSplit({ client: chain.client, now: () => clock });
  const id = chain.open();
  chain.join(id, who(1));
  Object.assign(chain.balances, { [ROOMS]: 25_000_000n * M * WEI + 7n, [VAULT]: 600_000_000n * M * WEI + 5n, [CREATOR]: 3n * WEI + WEI / 2n });
  const [split, again] = await Promise.all([splitOf(token, { id, total: '1' }), splitOf({ ...token, address: TOKEN.toLowerCase() }, { id, total: '1' })]);
  assert.deepEqual(split, {
    inRoom: String(15_000_000n * M), otherRooms: String(10_000_000n * M), unsold: String(600_000_000n * M), creator: '3', others: String(SUPPLY - 625_000_000n * M - 3n),
  });
  assert.equal(sum(split), SUPPLY);
  assert.equal(again, split);
  assert.equal(reads, 1);

  assert.deepEqual([(await splitOf(token)).inRoom, (await splitOf(token)).otherRooms], ['0', String(25_000_000n * M)], 'the page of the token');
  assert.equal(reads, 2);
  clock = 20_000;
  await splitOf(token, { id, total: '1' });
  assert.equal(reads, 3);
  await splitOf(token, { id, total: '2' });
  assert.equal(reads, 4, 'something moved in the room');
});

test('a visitor who may not ask gets what is known', async () => {
  const chain = fakeChain();
  let clock = 0;
  const splitOf = createSplit({ client: chain.client, now: () => clock }), no = () => false;
  assert.equal(await splitOf(token, null, no), null);
  const split = await splitOf(token, null, () => true);
  clock = 60_000;
  assert.equal(await splitOf(token, null, no), split, 'older is better than nothing');
});

test('a chain that does not answer gives null, and is asked again', async () => {
  const chain = fakeChain(), splitOf = createSplit({ client: chain.client });
  chain.down = true;
  assert.equal(await splitOf(token), null);
  chain.down = false;
  assert.equal(sum(await splitOf(token)), SUPPLY);
});
