// Practice rooms: our nine bots walk into a tiny room, so that one visitor can see the whole story in a few minutes.
// The bots are ours and the pages say so. How they vote is drawn by lot where nobody can look, not even this file: see sealer.js.
import { randomInt } from 'node:crypto';
import { formatEther, getAddress, isAddress, maxUint256, parseEther, parseEventLogs } from 'viem';
import { ABI, ADDR } from '../shared/chain.js';
import { GAME_GAS, PRACTICE, UNIT_WEI, limitsOf } from '../shared/rules.js';
import { statusAt } from '../shared/status.js';
import { createLimits } from './limits.js';
import { Refused, brief, log, refusal } from './rpc.js';
import { PHASE, timesOf } from './store.js';

const PREPARED = 2; // sealed ballots that wait in memory for each bot. Sealing one takes seconds
const APART_MS = [1_000, 3_000]; // between two bots
const TRIES = 5; // of one bot for one room
const TIME_TO_JOIN = 300; // seconds that a waiting room must still have for a new visitor
const TIME_TO_FILL = 60; // seconds. A room with less left is not worth the gas of the bots
const ROOMS_AT_ONCE = 6; // a bot holds 100,000 tokens and brings 15,000
const KNOWN_WITHIN_MS = 20_000;
const LIMITS = { room: { network: 6, all: 40 }, kit: { network: 3, all: 60 } }; // in 24 hours

export const KIT_GAS = parseEther('0.0006'); // for about five games
/** Test BNB is hard to get. Below `low` a wallet is filled up to `full` by the host. */
export const GAS = {
  bot: { low: parseEther('0.0002'), full: parseEther('0.0005') }, // a room costs a bot about 0.00006
  runner: { low: parseEther('0.0004'), full: parseEther('0.001') },
};
const HOST_OPENS = parseEther('0.0001'), BOT_SITS = parseEther('0.0001'); // with less than that there is no new room
const HOST_KEEPS = parseEther('0.001'); // kits and bots never take this, it is for posting answers
const REFUEL_PAUSE = 600; // seconds

const ROOMS = { address: getAddress(ADDR.rooms), abi: ABI.rooms }, TOKEN = { address: getAddress(ADDR.token), abi: ABI.erc20 };
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** What the API needs when this server has no host wallet. */
export const noPractice = {
  state: async () => ({ roomId: null, kitsLeft: 0, roomsLeft: 0, kit: { units: '0', gasWei: '0' } }),
  room: async () => { throw new Refused(503, 'There are no practice rooms right now.'); },
  kit: async () => { throw new Refused(503, 'There are no test tokens to give away right now.'); },
};

/**
 * @param {{client: import('viem').PublicClient, store: object, limits?: object, host: object, bots: object[], runner?: {address: string},
 *   seal: (wallet: string) => Promise<{ballot: string, proof: string}>, pause?: (ms: number) => Promise<void>}} parts
 *   host, bots, runner: see wallet.js
 */
export function createPractice({ client, store, limits = createLimits(store), host, bots, runner, seal, pause = sleep }) {
  const nowSec = () => Math.floor(Date.now() / 1000);
  const isBot = (wallet) => bots.some((bot) => bot.address === wallet);

  let terms; // of a practice room with our token. They never change
  const termsOf = () => (terms ??= client.readContract({ address: ADDR.market, abi: ABI.market, functionName: 'requireStandard', args: [TOKEN.address] })
    .then(({ maxSupply }) => limitsOf(maxSupply / UNIT_WEI, PRACTICE)).catch((error) => { terms = undefined; throw error; }));

  // ---- daily limits ----

  const leftToday = (kind) => LIMITS[kind].all - limits.total(kind);

  /** Counts one handout before it is made. `again`: this wallet may have a second one. @returns {() => void} takes it back when nothing was given */
  function reserve(kind, network, wallet, again = false) {
    if (wallet && !again && limits.hadWallet(kind, wallet)) {
      throw new Refused(429, 'This wallet already got its test tokens today. If they are in a room, take them out there: you find it under My rooms. If nothing arrived, use a new practice wallet. You can delete the old one in the wallet menu at the top. Otherwise try again tomorrow.');
    }
    if (limits.ofNetwork(kind, network) >= LIMITS[kind].network) {
      throw new Refused(429, kind === 'kit' ? 'Your network already got its test tokens for today. Try again tomorrow.' : 'Your network already opened its practice rooms for today. Try again tomorrow.');
    }
    if (leftToday(kind) <= 0) throw new Refused(429, kind === 'kit' ? 'All test tokens for today are given away. Try again tomorrow.' : 'All practice rooms for today are used up. Try again tomorrow.');
    return limits.add(kind, network, wallet);
  }

  // ---- the waiting room ----

  const unfillable = new Set(); // rooms in which a bot gave up

  /** Our practice rooms that still gather for at least `seconds`, the newest first. */
  const gathering = (seconds) => store.all(
    `SELECT rooms.* FROM rooms JOIN events ON room_id = id AND kind = 'opened' AND wallet = ?
     WHERE practice AND leave_until = 0 AND gather_end >= ? ORDER BY id DESC`, host.address, nowSec() + seconds);

  /** With room for a player once all bots are in. @param {bigint} players what is inside and does not belong to a bot */
  const hasPlace = ({ full, cap }, players) => BigInt(full) - BigInt(cap) * BigInt(bots.length) - players > 0n;

  /** As far as the database knows, for pages that only look. */
  function waitingRoom() {
    return gathering(TIME_TO_JOIN).find((room) => !unfillable.has(room.id) && hasPlace(room, store
      .all('SELECT wallet, units FROM members WHERE room_id = ? AND left_at IS NULL', room.id)
      .reduce((sum, { wallet, units }) => (isBot(wallet) ? sum : sum + BigInt(units)), 0n)))?.id ?? null;
  }

  /** A room and what each bot has in it, right now. */
  async function look(id) {
    const [room, ...members] = await client.multicall({
      allowFailure: false, batchSize: 16_384,
      contracts: [{ ...ROOMS, functionName: 'getRoom', args: [BigInt(id)] }, ...bots.map((bot) => ({ ...ROOMS, functionName: 'getMember', args: [BigInt(id), bot.address] }))],
    });
    if (!room.gatherEnd) throw new Error(`the node does not know room ${id} yet`);
    return { room, held: members.map(({ units }) => units), gathers: statusAt(room, nowSec()) === 'Gathering' };
  }

  async function findWaiting() {
    for (const { id } of gathering(TIME_TO_JOIN)) {
      if (unfillable.has(id)) continue;
      const { room, held, gathers } = await look(id);
      if (gathers && hasPlace(room, held.reduce((left, units) => left - units, room.total))) return id;
    }
    return null;
  }

  async function open(network) {
    await ourMoney();
    if (!canPay()) throw new Refused(503, 'We ran out of test BNB for practice rooms. Try again tomorrow.');
    if (runningRooms() >= ROOMS_AT_ONCE) throw new Refused(503, 'All our bots are busy in other practice rooms. Try again in a few minutes.');
    const undo = reserve('room', network);
    let id;
    try {
      const { logs } = await host.send({ ...ROOMS, functionName: 'openPracticeRoom', args: [TOKEN.address] });
      id = Number(parseEventLogs({ abi: ABI.rooms, logs, eventName: 'RoomOpened' })[0].args.id);
    } catch (error) {
      if (!error.maybeSent) undo();
      throw error;
    }
    log(`room ${id}: opened for practice`);
    seat(id);
    for (let waited = 0; waited < KNOWN_WITHIN_MS && !store.one('SELECT 1 FROM rooms WHERE id = ?', id); waited += 500) await pause(500);
    return id;
  }

  const canPay = () => money.host >= HOST_OPENS && bots.every((bot) => money.gas.get(bot.address) >= BOT_SITS);

  /** Rooms that hold tokens of our bots. */
  const runningRooms = () => store.all('SELECT room_id, wallet FROM members WHERE left_at IS NULL')
    .reduce((ids, { room_id: id, wallet }) => (isBot(wallet) ? ids.add(id) : ids), new Set(seating.keys())).size;

  let line = Promise.resolve();
  /** One visitor after another, so that two at once get the same room. */
  function room(network) {
    const found = line.then(async () => ({ roomId: await findWaiting() ?? await open(network) }));
    line = found.catch(() => {});
    return found;
  }

  // ---- the bots ----

  const ballots = new Map(bots.map((bot) => [bot, []]));
  const approved = new Set(); // bots that let the room contract take their tokens
  const seating = new Map(); // room -> the bots on their way into it
  const failures = new Map(); // "room bot" -> failed tries

  /** Seals ballots ahead of time, one after another. Each is made for one wallet and used once. */
  async function prepare() {
    for (const [bot, ready] of ballots) while (ready.length < PREPARED) ready.push(await seal(bot.address));
  }

  /** Lets every bot that is missing walk in, one after another. Also finishes what a restart has interrupted. */
  function seat(id) {
    if (seating.has(id)) return seating.get(id);
    const done = (async () => {
      const { held, gathers } = await look(id);
      if (!gathers) return;
      const missing = bots.filter((_, i) => !held[i]), joins = [];
      for (let i = missing.length - 1; i > 0; i--) { // in a new order each time
        const j = randomInt(i + 1);
        [missing[i], missing[j]] = [missing[j], missing[i]];
      }
      for (const bot of missing) {
        joins.push(walkIn(bot, id));
        await pause(randomInt(...APART_MS));
      }
      await Promise.all(joins);
    })().catch((error) => log(`room ${id}: the bots cannot come yet:`, brief(error))).finally(() => seating.delete(id));
    seating.set(id, done);
    return done;
  }

  async function walkIn(bot, id) {
    const key = `${id} ${bot.address}`;
    while ((failures.get(key) ?? 0) < TRIES) {
      try {
        const { room, held, gathers } = await look(id);
        if (!gathers || held[bots.indexOf(bot)]) return;
        await approve(bot);
        const { ballot, proof } = ballots.get(bot).shift() ?? await seal(bot.address);
        await bot.send({ ...ROOMS, functionName: 'join', args: [BigInt(id), room.cap, ballot, proof] });
        return;
      } catch (error) {
        if (['WrongStatus', 'WaitingForCreator'].includes(refusal(error))) return; // it filled up without this bot
        const failed = (failures.get(key) ?? 0) + 1;
        failures.set(key, failed);
        log(`room ${id}: bot ${bot.address} could not join:`, error.name, brief(error));
        await pause(2_000 * failed);
      }
    }
    unfillable.add(id);
  }

  async function approve(bot) {
    if (approved.has(bot)) return;
    const allowance = await client.readContract({ ...TOKEN, functionName: 'allowance', args: [bot.address, ROOMS.address] });
    if (allowance < maxUint256 / 2n) await bot.send({ ...TOKEN, functionName: 'approve', args: [ROOMS.address, maxUint256] });
    approved.add(bot);
  }

  const leaving = new Map(); // "room bot" -> { busy, next, tries }

  /** Bots take their tokens out when a room is over, for whatever reason. */
  async function leave({ id, wallet }) {
    const key = `${id} ${wallet}`, plan = leaving.get(key) ?? { busy: false, next: 0, tries: 0 };
    leaving.set(key, plan);
    if (plan.busy || nowSec() < plan.next) return;
    plan.busy = true;
    try {
      await bots.find((bot) => bot.address === wallet).send({ ...ROOMS, functionName: 'takeOut', args: [BigInt(id)] });
    } catch (error) {
      if (refusal(error) !== 'NotInRoom') log(`room ${id}: bot ${wallet} could not take its tokens out:`, brief(error));
    }
    plan.next = nowSec() + 60 * 2 ** Math.min(plan.tries++, 6); // if it worked, the database knows long before
    plan.busy = false;
  }

  /** Starts what is due and does not wait for it. @returns {Promise<any>} when all of it is done */
  function round() {
    const head = store.head();
    if (!head) return Promise.resolve();
    const rooms = gathering(TIME_TO_FILL).map(({ id }) => id);
    for (const id of unfillable) if (!rooms.includes(id)) unfillable.delete(id);
    for (const key of failures.keys()) if (!rooms.includes(parseInt(key, 10))) failures.delete(key);
    const inside = (id) => store.all('SELECT wallet FROM members WHERE room_id = ? AND left_at IS NULL', id).filter(({ wallet }) => isBot(wallet)).length;
    const toFill = rooms.filter((id) => !unfillable.has(id) && inside(id) < bots.length);

    const toLeave = store.all(`SELECT id, wallet FROM rooms JOIN members ON room_id = id WHERE practice AND left_at IS NULL AND ${PHASE} = 'over'`, head.time)
      .filter(({ wallet }) => isBot(wallet));
    for (const key of leaving.keys()) if (!toLeave.some(({ id, wallet }) => key === `${id} ${wallet}`)) leaving.delete(key);
    return Promise.all([...toFill.map(seat), ...toLeave.map(leave)]);
  }

  // ---- gas and gifts ----

  let money; // as of the last look, less what was promised since: the host's wei and token wei, and the gas of the others
  let promised = 0n; // wei that the host has agreed to pay and that may still be in its balance
  const refueled = new Map(); // address -> when

  async function count() {
    const wallets = [...(runner ? [runner] : []), ...bots], gasOf = ({ address }) => client.getBalance({ address });
    const [wei, tokens, ...gas] = await Promise.all([gasOf(host), client.readContract({ ...TOKEN, functionName: 'balanceOf', args: [host.address] }), ...wallets.map(gasOf)]);
    money = { host: wei - promised, tokens, gas: new Map(wallets.map(({ address }, i) => [address, gas[i]])) };
  }
  /** Waits for the first look after a start. Until then nobody can say that we ran dry. */
  const ourMoney = async () => { if (!money) await count(); };

  /** Takes wei off our own count before it is paid, so that two at once cannot both have the last of it. @returns {() => void} for when it is paid, or never will be */
  function promise(wei) {
    money.host -= wei;
    promised += wei;
    return () => { promised -= wei; };
  }

  /** Looks at every wallet of ours and fills up the ones that run low, the runner first. */
  async function refuel() {
    await count();
    for (const [{ address }, { low, full }, keep] of [...(runner ? [[runner, GAS.runner, HOST_OPENS]] : []), ...bots.map((bot) => [bot, GAS.bot, HOST_KEEPS])]) {
      const wei = money.gas.get(address), missing = full - wei;
      if (wei >= low || money.host - missing < keep || nowSec() - (refueled.get(address) ?? 0) < REFUEL_PAUSE) continue;
      refueled.set(address, nowSec());
      const done = promise(missing);
      try {
        await host.pay(address, missing);
        money.gas.set(address, full);
        log(`gas for ${address}: ${formatEther(missing)} tBNB`);
      } catch (error) { // the others still get theirs
        log(`no gas for ${address}:`, brief(error));
      }
      done();
    }
  }

  /** Kits with gas that we can still pay today. They get at most half of what there is, so that one day never takes everything. */
  const payableKits = () => Math.max(0, Number((money.host - HOST_KEEPS - BigInt(limits.total('kit')) * KIT_GAS) / 2n / KIT_GAS));

  const onTheWay = new Set(); // wallets that get their kit right now

  /** Test tokens for one practice room and a little gas. A wallet that has gas gets none. */
  async function kit(network, address) {
    if (typeof address !== 'string' || !isAddress(address, { strict: false })) throw new Refused(400, 'This is not a wallet address.');
    const wallet = getAddress(address);
    if (onTheWay.has(wallet)) throw new Refused(429, 'Your kit is on its way. Look again in a minute.');
    onTheWay.add(wallet);
    try { return await give(network, wallet); } finally { onTheWay.delete(wallet); }
  }

  async function give(network, wallet) {
    const { cap } = await termsOf(), wei = cap * UNIT_WEI;
    const [own, held] = await Promise.all([client.getBalance({ address: wallet }), client.readContract({ ...TOKEN, functionName: 'balanceOf', args: [wallet] })]);
    // The gas of its kit never came or is used up. Tokens are not sent twice: they may still be on their way, or sit in a room.
    const onlyGas = limits.hadWallet('kit', wallet) && held >= wei && own < GAME_GAS, gasWei = own >= KIT_GAS ? 0n : KIT_GAS;
    await ourMoney();
    if (!onlyGas && money.tokens < wei) throw new Refused(503, 'We have no test tokens left to give away.');
    if (money.host < HOST_KEEPS || (gasWei && !payableKits())) throw new Refused(503, 'We have no test BNB left to give away today. Try again tomorrow.');
    const undo = reserve('kit', network, wallet, onlyGas), done = promise(gasWei);
    if (!onlyGas) money.tokens -= wei;
    try {
      if (onlyGas) return { tx: (await host.pay(wallet, gasWei)).transactionHash, units: '0', gasWei: String(gasWei) };
      let tx, paid = gasWei;
      try {
        ({ transactionHash: tx } = await host.send({ ...TOKEN, functionName: 'transfer', args: [wallet, wei] }));
      } catch (error) {
        if (!error.maybeSent) undo();
        throw error;
      }
      if (gasWei) {
        try {
          await host.pay(wallet, gasWei);
        } catch (error) { // a contract can refuse the payment at our cost, so the kit counts all the same
          paid = 0n;
          log(`no gas for ${wallet}:`, brief(error));
        }
      }
      return { tx, units: String(cap), gasWei: String(paid) };
    } finally {
      done();
    }
  }

  async function state() {
    const { cap } = await termsOf();
    await ourMoney();
    return {
      roomId: waitingRoom(),
      kitsLeft: Math.max(0, Math.min(leftToday('kit'), payableKits(), Number(money.tokens / (cap * UNIT_WEI)))),
      roomsLeft: canPay() ? Math.max(0, leftToday('room')) : 0,
      kit: { units: String(cap), gasWei: String(KIT_GAS) },
    };
  }

  /** How many test tokens are left to give away, and how few are too few. */
  async function stock() {
    const { cap } = await termsOf();
    await ourMoney();
    return { units: money.tokens / UNIT_WEI, low: cap * 20n };
  }

  return { state, room, kit, round, prepare, refuel, stock };
}
