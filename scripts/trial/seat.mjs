// A real room with a creator seat, not a practice one: goal 5%, two hours from full to the answer, then locked.
// Ten of our wallets fill it. Without the creator it cannot start.
//   node scripts/trial/seat.mjs --dry       only reads: what every wallet has and what would happen
//   node scripts/trial/seat.mjs             a lock of one day. With --days 3 or --days 7 a longer one
//   node scripts/trial/seat.mjs --room 16   goes on with room 16 after a stop. Wallets that are in stay as they are
// Two of the eleven ballots say no, with --no 1 only one, so the answer is a yes. The script never buys or moves tokens to
// get there: when a wallet has too little, it says so and sends nothing.
// The server (or anybody else) posts the answer. After the lock every wallet takes its tokens out with scripts/trial/out.mjs.
import { parseArgs } from 'node:util';
import { formatEther, keccak256, maxUint256, parseEther } from 'viem';
import { ABI } from '../../shared/chain.js';
import { amount, words } from '../../shared/format.js';
import { CHOICES, UNIT_WEI, limitsOf } from '../../shared/rules.js';
import { decideAt, statusAt, unlockAt } from '../../shared/status.js';
import { account, assert, book, logsOf, pub, read, send, wallet, zama } from '../lib.mjs';

const { values: options } = parseArgs({
  options: { dry: { type: 'boolean', default: false }, days: { type: 'string' }, no: { type: 'string', default: '2' }, room: { type: 'string' } },
});
const stop = (text) => { console.log(text); process.exit(1); };
const { rooms, token } = book(), R = ABI.rooms, E = ABI.erc20;
const OTHERS = [...Array.from({ length: 9 }, (_, i) => `BOT${i + 1}`), 'PLAYER'], NAMES = [...OTHERS, 'DEPLOYER'];
const terms = { goalBps: 500, gather: 86_400, window: 3_600, lock: Number(options.days ?? 1) * 86_400, creatorSeat: true };
if (!CHOICES.lock.includes(terms.lock)) stop('--days is 1, 3 or 7.');
if (!['1', '2'].includes(options.no)) stop('--no is 1 or 2.');
if (options.room !== undefined && !/^[1-9]\d*$/.test(options.room)) stop('--room is the number of a room.');
if (options.room && options.days) stop('A room that is open has its lock already. Leave out --days.');

const JOIN_GAS = parseEther('0.00008'), OPEN_GAS = parseEther('0.00003'); // measured: 0.00005 with the approval, and 0.00002
let id = options.room ? BigInt(options.room) : null;
const readRoom = () => read(rooms.address, R, 'getRoom', [id]);
const unitsIn = async (name) => (await read(rooms.address, R, 'getMember', [id, account(name).address])).units;
const now = async () => Number((await pub.getBlock()).timestamp);

// ---- what there is, only reading ----

const room = id ? await readRoom() : { ...terms, ...limitsOf(await read(token.address, E, 'totalSupply') / UNIT_WEI, terms) };
const { cap, full, seat, lock } = room;
if (id) {
  if (room.token !== token.address || room.practice || !seat) stop(`Room ${id} is not a room for $${token.symbol} with a seat for the creator.`);
  const status = statusAt(room, await now());
  if (status !== 'Gathering') stop(`Room ${id} does not gather any more: ${status}. There is nothing left to do here.`);
}
console.log(`${id ? `room ${id}` : 'a new room'}: full at ${amount(full)} $${token.symbol}, at most ${amount(cap)} from one wallet, the creator brings ${amount(seat)}, locked for ${words(lock)}`);

async function look(name) {
  const { address } = account(name), need = JOIN_GAS + (name === 'DEPLOYER' && !id ? OPEN_GAS : 0n);
  const [held, gas, inside] = await Promise.all([read(token.address, E, 'balanceOf', [address]), pub.getBalance({ address }), id ? unitsIn(name) : 0n]);
  const missing = inside ? [] : [
    held < cap * UNIT_WEI && `${amount(cap - held / UNIT_WEI)} $${token.symbol}`, gas < need && `${formatEther(need - gas)} test BNB`,
  ].filter(Boolean);
  const plan = inside ? `is in with ${amount(inside)}` : missing.length ? `MISSING ${missing.join(' and ')}` : `would bring ${amount(cap)}`;
  return { line: `  ${name.padEnd(8)} ${address}  ${amount(held / UNIT_WEI)} $${token.symbol}, ${formatEther(gas)} test BNB: ${plan}`, isShort: missing.length > 0 };
}
const found = await Promise.all(NAMES.map(look));
for (const { line } of found) console.log(line);
console.log(`${NAMES.length - options.no} of ${NAMES.length} ballots say lock, ${options.no} no. Which ones comes from the creator's key and is not printed.`);
if (found.some(({ isShort }) => isShort)) stop('Something is missing, so nothing was sent.');
if (options.dry) {
  console.log('Nothing is missing. This was a dry run, nothing was sent.');
  process.exit(0);
}

// ---- sending ----

const creator = wallet('DEPLOYER'); // created the token
if (!id) {
  const opened = await send(creator, rooms.address, R, 'openRoom', [token.address, terms]);
  ({ id } = logsOf(R, opened, 'RoomOpened')[0].args);
  console.log(`room ${id} is open. If this stops halfway: node scripts/trial/seat.mjs --room ${id} --no ${options.no}`);
}

/** Draws the ballots that say no. After a stop it draws the same ones, and nobody without the creator's key can do that. */
async function drawNo() {
  const lots = await Promise.all(NAMES.map(async (name) => [keccak256(await creator.account.signMessage({ message: `Nobody Moves, room ${id}, the lot of ${name}` })), name]));
  return lots.sort().slice(0, Number(options.no)).map(([, name]) => name);
}
const saysNo = await drawNo();

async function bring(name) {
  if (await unitsIn(name)) return;
  const z = await zama(name), me = z.w.account.address;
  if (await read(token.address, E, 'allowance', [me, rooms.address]) < maxUint256 / 2n) await send(z.w, token.address, E, 'approve', [rooms.address, maxUint256]);
  await send(z.w, rooms.address, R, 'join', [id, cap, ...await z.ballot(rooms.address, !saysNo.includes(name))]);
}
for (const name of OTHERS) if ((await readRoom()).total < full) await bring(name); // a stranger may have come in, and then only the creator is missing
assert(statusAt(await readRoom(), await now()) === 'Gathering', 'all tokens are there, but the creator is not: the room does not start');
await bring('DEPLOYER');
const last = await readRoom(), at = (seconds) => new Date(seconds * 1000).toISOString();
assert(statusAt(last, await now()) === 'LastCall', 'the creator sat down and the room is full');
console.log(`everybody can leave until ${at(last.leaveUntil)}, locked or not it ends by ${at(unlockAt(last))}`);
console.log(`Switch RUNNER and PRACTICE of the server on again before ${at(decideAt(last))}, else nobody posts the answer.`);
process.exit(0);
