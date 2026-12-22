import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GAME_GAS, PRACTICE } from '../shared/rules.js';
import { createAnswers } from './answers.js';
import { createIndexer } from './indexer.js';
import { GAS, KIT_GAS, createPractice, noPractice } from './practice.js';
import { drawLot } from './sealer.js';
import { DAY, M, TOKEN, emptyStore, fakeChain, useClock, who } from './testing.js';

const CAP = 15_000n * M, HOST = who(100), RUNNER = who(101), BOTS = Array.from({ length: 9 }, (_, i) => who(110 + i)), PLAYER = who(1);
const RICH = 10n ** 17n;

function setup(t) {
  const chain = fakeChain(), lines = useClock(t, chain), store = emptyStore(), indexer = createIndexer({ client: chain.client, store });
  const host = chain.wallet(HOST), bots = BOTS.map(chain.wallet), sealed = [];
  for (const address of [HOST, RUNNER, ...BOTS]) chain.gas[address] = RICH;
  chain.balances[HOST] = 100n * CAP * 10n ** 12n;
  let line = Promise.resolve();
  const read = () => (line = line.then(indexer.round, indexer.round)); // one round after another, as in the server
  const s = {
    chain, lines, store, host, bots, sealed, read, answers: createAnswers(store), pauses: [],
    start() {
      s.practice = createPractice({
        client: chain.client, store, host, bots, runner: { address: RUNNER },
        seal: async (wallet) => { sealed.push(wallet); return { ballot: `sealed ${sealed.length}`, proof: '0x01' }; },
        pause: async (ms) => { s.pauses.push(ms); chain.wait(1); await read(); }, // a second on the chain for every pause
      });
      return s.practice.refuel();
    },
    /** Some seconds pass and everything that is due gets done. */
    async wait(seconds = 1) { chain.wait(seconds); await read(); await s.practice.round(); chain.wait(1); await read(); },
    inside: (id) => s.answers.room(id).members.filter(({ left }) => left === null).map(({ wallet }) => wallet),
  };
  return s;
}
/** A server that has read the chain, with its wallets. */
async function running(t) {
  const s = setup(t);
  s.chain.wait(1);
  await s.read();
  await s.start();
  return s;
}

test('one visitor: a room opens, nine bots walk in one after another, and the tenth place stays free', async (t) => {
  const s = await running(t);
  await s.practice.prepare();
  assert.equal(s.sealed.length, 18);
  const { roomId } = await s.practice.room('net');
  assert.ok(s.answers.room(roomId), 'the visitor can look at it at once');
  assert.ok(s.inside(roomId).length < 9);
  await s.wait();
  assert.deepEqual(s.inside(roomId).toSorted(), BOTS.toSorted());
  assert.notDeepEqual(s.inside(roomId), BOTS, 'in a new order each time (this fails once in 362,880 runs)');
  assert.ok(s.pauses.filter((ms) => ms !== 500).every((ms) => ms >= 1_000 && ms < 3_000));
  assert.equal(new Set(s.chain.ballots).size, 9, 'every ballot is used once');
  assert.equal(s.chain.status(roomId), 'Gathering');
  assert.equal((await s.practice.state()).roomId, roomId);
  s.chain.join(roomId, PLAYER, CAP);
  assert.equal(s.chain.status(roomId), 'LastCall');
  await s.wait();
  assert.equal((await s.practice.state()).roomId, null);
});

test('two visitors at once get the same room. When it is taken, the next one gets another', async (t) => {
  const s = await running(t);
  const [one, two] = await Promise.all([s.practice.room('a'), s.practice.room('b')]);
  assert.deepEqual(one, two);
  assert.equal(s.store.one('SELECT count(*) AS n FROM handouts').n, 1, 'only the one who opened it is counted');
  s.chain.join(one.roomId, PLAYER, CAP); // the player was faster than the last bots
  const next = await s.practice.room('b');
  assert.notEqual(next.roomId, one.roomId);
  await s.wait();
  await s.wait();
  assert.deepEqual([s.chain.rooms[0].members, s.chain.rooms[1].members], [10, 9], 'each bot sits in both');
  s.chain.join(next.roomId, who(2), CAP / 2n);
  assert.deepEqual(await s.practice.room('c'), next, 'half a place is still free');
  s.chain.join(next.roomId, who(3), CAP);
  assert.equal(s.chain.status(next.roomId), 'LastCall');
});

test('a player who leaves in the last call makes the place free again', async (t) => {
  const s = await running(t);
  const { roomId } = await s.practice.room('a');
  await s.wait();
  s.chain.join(roomId, PLAYER, CAP);
  s.chain.takeOut(roomId, PLAYER);
  await s.wait();
  assert.deepEqual(await s.practice.room('b'), { roomId });
  s.chain.wait(1_500); // less than five minutes left
  await s.wait();
  assert.notEqual((await s.practice.room('b')).roomId, roomId);
  await s.wait();
});

test('a restart in the middle: the missing bots still come, nobody twice, and the limits stay', async (t) => {
  const s = await running(t);
  const broken = Object.assign(new Error('the node is down'), { details: '' });
  for (const bot of s.bots.slice(4)) bot.fail = broken;
  const { roomId } = await s.practice.room('a');
  for (const bot of s.bots) bot.fail = null;
  await s.start();
  await s.wait();
  await s.wait();
  assert.equal(s.inside(roomId).length, 9);
  assert.equal(s.bots.reduce((n, bot) => n + bot.sent.filter(([name]) => name === 'join').length, 0), 9);
  assert.equal((await s.practice.state()).roomsLeft, 39);
});

test('a bot that fails is tried again. When it gives up, new visitors get another room and everybody gets out', async (t) => {
  const s = await running(t);
  s.bots[3].fail = new Error('no gas');
  const { roomId } = await s.practice.room('a');
  for (let i = 0; i < 4; i++) await s.wait();
  assert.equal(s.lines.filter((line) => line.includes('could not join')).length, 5);
  assert.equal(s.inside(roomId).length, 8);
  assert.equal((await s.practice.state()).roomId, null);
  for (let i = 0; i < 20; i++) await s.wait();
  assert.equal(s.lines.filter((line) => line.includes('could not join')).length, 5, 'and no more');
  s.bots[3].fail = null;
  assert.notEqual((await s.practice.room('a')).roomId, roomId);
  s.chain.wait(1_800);
  await s.wait();
  assert.deepEqual(s.inside(roomId), []);
});

test('bots take their tokens out once the room is over, and only then', async (t) => {
  const s = await running(t);
  const { roomId } = await s.practice.room('a');
  await s.wait();
  s.chain.join(roomId, PLAYER, CAP);
  s.chain.toCount(roomId);
  s.chain.close(roomId);
  s.chain.answer(roomId, true);
  await s.wait(200);
  assert.equal(s.inside(roomId).length, 10, 'locked');
  s.bots[0].fail = new Error('the node is down');
  await s.wait(100);
  assert.deepEqual(s.inside(roomId).toSorted(), [BOTS[0], PLAYER].toSorted());
  s.bots[0].fail = null;
  await s.wait(61);
  assert.deepEqual(s.inside(roomId), [PLAYER]);
  const sent = s.bots.map((bot) => bot.sent.length);
  await s.wait(600);
  assert.deepEqual(s.bots.map((bot) => bot.sent.length), sent, 'nothing is sent for a room that is done');
});

test('rooms that strangers open get no bots', async (t) => {
  const s = await running(t);
  s.chain.open(PRACTICE, PLAYER);
  await s.wait();
  await s.wait();
  assert.equal(s.chain.rooms[0].members, 0);
  assert.equal((await s.practice.state()).roomId, null);
  assert.equal((await s.practice.room('a')).roomId, 2);
  await s.wait();
});

test('what a bot says is drawn by lot', () => {
  const draws = Array.from({ length: 20_000 }, drawLot), share = draws.filter(Boolean).length / draws.length;
  assert.ok(share > 0.7 && share < 0.74, `${share} say lock`);
});

test('rooms: six a day for a network, forty for all, and the limits end after a day', async (t) => {
  const s = await running(t);
  const next = async (network) => { const { roomId } = await s.practice.room(network); await s.wait(); await s.wait(PRACTICE.gather); return roomId; };
  for (let i = 0; i < 6; i++) await next('a');
  await assert.rejects(s.practice.room('a'), { status: 429, message: /Your network already opened/ });
  await s.start(); // the total stays
  for (let i = 0; i < 34; i++) await next(`b${i}`);
  assert.equal((await s.practice.state()).roomsLeft, 0);
  await assert.rejects(s.practice.room('c'), { status: 429, message: /for today are used up/ });
  s.chain.wait(DAY);
  await s.wait();
  assert.ok(await s.practice.room('a'));
  assert.ok(!JSON.stringify(s.store.all('SELECT * FROM handouts')).includes('"a"'), 'networks are not stored as they are');
});

test('a room that could not be opened is not counted', async (t) => {
  const s = await running(t);
  s.host.fail = new Error('the node is down');
  await assert.rejects(s.practice.room('a'));
  s.host.fail = null;
  assert.equal((await s.practice.state()).roomsLeft, 40);
  assert.ok(await s.practice.room('a'), 'and the line goes on');
  await s.wait();
});

test('no more rooms than the bots have tokens for', async (t) => {
  const s = await running(t);
  for (let i = 0; i < 6; i++) { const { roomId } = await s.practice.room(`a${i}`); await s.wait(); s.chain.join(roomId, who(20 + i), CAP); await s.read(); }
  await assert.rejects(s.practice.room('b'), { status: 503, message: /busy/ });
});

test('a kit: once a day for a wallet, three for a network, sixty for all', async (t) => {
  const s = await running(t);
  const before = s.chain.gas[HOST];
  const kit = await s.practice.kit('a', PLAYER.toLowerCase());
  assert.deepEqual([kit.units, kit.gasWei], [String(CAP), String(KIT_GAS)]);
  assert.deepEqual([s.chain.balances[PLAYER], s.chain.gas[PLAYER], before - s.chain.gas[HOST]], [CAP * 10n ** 12n, KIT_GAS, KIT_GAS]);
  await assert.rejects(s.practice.kit('b', PLAYER), { status: 429, message: /This wallet.*My rooms/ });
  s.chain.gas[who(2)] = KIT_GAS;
  assert.equal((await s.practice.kit('a', who(2))).gasWei, '0', 'it has enough of its own');
  const both = await Promise.allSettled([s.practice.kit('a', who(3)), s.practice.kit('a', who(3))]);
  assert.deepEqual(both.map(({ status }) => status).toSorted(), ['fulfilled', 'rejected'], 'two clicks');
  await assert.rejects(s.practice.kit('a', who(4)), { status: 429, message: /Your network/ });
  await s.start();
  await assert.rejects(s.practice.kit('b', PLAYER), { status: 429, message: /This wallet/ }, 'also after a restart');
  for (let i = 0; i < 57; i++) await s.practice.kit(`n${i}`, who(1_000 + i));
  assert.equal((await s.practice.state()).kitsLeft, 0);
  await assert.rejects(s.practice.kit('z', who(5)), { status: 429, message: /All test tokens/ });
  s.chain.wait(DAY);
  assert.ok(await s.practice.kit('a', PLAYER));
  for (const bad of [undefined, 5, 'x', '0x12']) await assert.rejects(s.practice.kit('a', bad), { status: 400 });
});

test('a failed kit can be asked for again, a wallet that refuses the gas cannot drain us', async (t) => {
  const s = await running(t);
  s.host.fail = new Error('the node is down');
  await assert.rejects(s.practice.kit('a', PLAYER), /down/);
  s.host.fail = null;
  const { pay } = s.host;
  s.host.pay = async () => { throw new Error('refused on chain'); };
  assert.equal((await s.practice.kit('a', PLAYER)).gasWei, '0');
  for (let i = 0; i < 2; i++) await assert.rejects(s.practice.kit('a', PLAYER), /refused on chain/);
  s.host.pay = pay;
  await assert.rejects(s.practice.kit('a', PLAYER), { status: 429, message: /Your network/ }, 'every try counts');
});

test('a wallet that has its tokens but no gas gets the gas alone, everybody else hears what to do', async (t) => {
  const s = await running(t), { pay } = s.host, tokens = CAP * 10n ** 12n;
  s.host.pay = async () => { throw new Error('the node is down'); };
  assert.equal((await s.practice.kit('a', PLAYER)).gasWei, '0');
  s.host.pay = pay;
  const { units, gasWei, tx } = await s.practice.kit('a', PLAYER);
  assert.deepEqual([units, gasWei, typeof tx], ['0', String(KIT_GAS), 'string']);
  assert.deepEqual([s.chain.balances[PLAYER], s.chain.gas[PLAYER]], [tokens, KIT_GAS], 'no tokens twice');
  assert.equal((await s.practice.state()).kitsLeft, 58, 'it counts as one more kit');

  s.chain.gas[PLAYER] = GAME_GAS; // enough for one more game
  await assert.rejects(s.practice.kit('a', PLAYER), { status: 429, message: /This wallet.*If nothing arrived, use a new practice wallet/ });
  s.chain.gas[PLAYER] = GAME_GAS - 1n;
  s.chain.balances[PLAYER] = tokens - 1n; // the rest is in a room
  await assert.rejects(s.practice.kit('a', PLAYER), { status: 429, message: /This wallet/ });
  s.chain.balances[PLAYER] = tokens;
  assert.equal((await s.practice.kit('a', PLAYER)).units, '0');
  s.chain.gas[PLAYER] = 0n;
  await assert.rejects(s.practice.kit('a', PLAYER), { status: 429, message: /Your network/ });
});

test('asking again while the kit is on its way sends nothing twice', async (t) => {
  const s = await running(t), { pay } = s.host;
  let go;
  s.host.pay = async (to, wei) => { await new Promise((done) => { go = done; }); return pay.call(s.host, to, wei); };
  const first = s.practice.kit('a', PLAYER);
  while (!go) await new Promise(setImmediate);
  assert.equal(s.chain.balances[PLAYER], CAP * 10n ** 12n, 'the tokens are there, the gas is not');
  await assert.rejects(s.practice.kit('a', PLAYER), { status: 429, message: /on its way/ });
  go();
  assert.equal((await first).gasWei, String(KIT_GAS));
  assert.deepEqual([s.chain.gas[PLAYER], (await s.practice.state()).kitsLeft], [KIT_GAS, 59]);
});

test('a transaction of which nobody knows whether it was mined counts as given', async (t) => {
  const s = await running(t);
  s.host.fail = Object.assign(new Error('no answer'), { maybeSent: true });
  await assert.rejects(s.practice.kit('a', PLAYER), /no answer/);
  await assert.rejects(s.practice.room('a'), /no answer/);
  s.host.fail = null;
  await assert.rejects(s.practice.kit('a', PLAYER), { status: 429, message: /This wallet/ });
  const { kitsLeft, roomsLeft } = await s.practice.state();
  assert.deepEqual([kitsLeft, roomsLeft], [59, 39]);
});

test('kits never take the last of the gas, also when many ask at once, and at most half of it in one day', async (t) => {
  const s = await running(t), keep = 10n ** 15n;
  s.chain.gas[HOST] = keep + 10n * KIT_GAS;
  await s.practice.refuel();
  assert.equal((await s.practice.state()).kitsLeft, 5);
  const many = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => s.practice.kit(`n${i}`, who(1_000 + i))));
  assert.equal(many.filter(({ status }) => status === 'fulfilled').length, 5);
  assert.ok(many.filter(({ reason }) => reason).every(({ reason }) => reason.status === 503 && /tomorrow/.test(reason.message)));
  await s.practice.refuel();
  assert.deepEqual([s.chain.gas[HOST], (await s.practice.state()).kitsLeft], [keep + 5n * KIT_GAS, 0]);
  s.chain.wait(DAY);
  assert.equal((await s.practice.state()).kitsLeft, 2);
});

test('when the host has no test tokens left, nobody is sent away with another reason', async (t) => {
  const s = await running(t);
  s.chain.balances[HOST] = 2n * CAP * 10n ** 12n;
  await s.practice.refuel();
  assert.equal((await s.practice.state()).kitsLeft, 2);
  for (const n of [1, 2]) await s.practice.kit('a', who(n));
  assert.equal((await s.practice.state()).kitsLeft, 0);
  await assert.rejects(s.practice.kit('b', who(3)), { status: 503, message: /no test tokens left/ });
  assert.equal((await s.practice.stock()).units, 0n);
});

test('right after a start nobody is told that we ran dry, and one failed payment does not stop the others', async (t) => {
  const s = setup(t);
  s.chain.wait(1);
  await s.read();
  for (const address of [RUNNER, BOTS[8]]) s.chain.gas[address] = 1n;
  const { pay } = s.host;
  s.host.pay = async (to, wei) => { if (to === RUNNER) throw new Error('the node is down'); return pay.call(s.host, to, wei); };
  const filling = s.start(), { kitsLeft } = await s.practice.state();
  assert.equal(kitsLeft, 60);
  await filling;
  assert.deepEqual([s.chain.gas[RUNNER], s.chain.gas[BOTS[8]]], [1n, GAS.bot.full]);
  assert.ok(await s.practice.room('a'));
  await s.wait();
});

test('gas: the host fills up what runs low, never loops, and keeps the last of it for the bots', async (t) => {
  const s = await running(t);
  s.chain.gas[RUNNER] = GAS.runner.low - 1n;
  s.chain.gas[BOTS[2]] = 1n;
  await s.practice.refuel();
  assert.deepEqual(s.host.sent, [['pay', RUNNER, GAS.runner.full - GAS.runner.low + 1n], ['pay', BOTS[2], GAS.bot.full - 1n]]);
  s.chain.gas[BOTS[2]] = 1n; // as a node that is behind would say
  await s.practice.refuel();
  assert.equal(s.host.sent.length, 2, 'not again at once');

  s.chain.gas[BOTS[2]] = GAS.bot.full;
  s.chain.gas[HOST] = 10n ** 15n; // kits end here, rooms do not
  await s.practice.refuel();
  assert.deepEqual([(await s.practice.state()).kitsLeft, (await s.practice.state()).roomsLeft], [0, 40]);
  await assert.rejects(s.practice.kit('a', PLAYER), { status: 503 });
  assert.ok(await s.practice.room('a'));
  await s.wait();
  s.chain.gas[BOTS[2]] = s.chain.gas[RUNNER] = 1n;
  s.chain.wait(700);
  await s.practice.refuel();
  assert.deepEqual(s.host.sent.filter(([name]) => name === 'pay').slice(2), [], 'the answers come first, but this host cannot pay even that');
  s.chain.gas[HOST] = 2n * 10n ** 15n;
  await s.practice.refuel();
  assert.deepEqual(s.host.sent.filter(([name]) => name === 'pay').slice(2), [['pay', RUNNER, GAS.runner.full - 1n]], 'the last of it is for the answers');
  s.chain.gas[HOST] = 10n ** 13n;
  s.chain.wait(700);
  await s.practice.refuel();
  assert.equal(s.host.sent.filter(([name]) => name === 'pay').length, 3, 'nothing left to give');
  assert.equal((await s.practice.state()).roomsLeft, 0);
});

test('no new room while a bot cannot pay for its seat', async (t) => {
  const s = await running(t);
  s.chain.gas[HOST] = 3n * 10n ** 14n;
  s.chain.gas[BOTS[8]] = 10n ** 13n;
  await s.practice.refuel();
  assert.equal((await s.practice.state()).roomsLeft, 0);
  await assert.rejects(s.practice.room('a'), { status: 503 });
  s.chain.gas[HOST] = RICH;
  await s.practice.refuel();
  assert.ok(await s.practice.room('a'));
  await s.wait();
});

test('without a host there is no practice', async () => {
  assert.deepEqual(await noPractice.state(), { roomId: null, kitsLeft: 0, roomsLeft: 0, kit: { units: '0', gasWei: '0' } });
  await assert.rejects(noPractice.room(), { status: 503 });
  await assert.rejects(noPractice.kit(), { status: 503 });
});
