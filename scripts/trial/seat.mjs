// A real room with a creator seat, not a practice one: goal 5%, two hours from full to the answer, locked for a day.
//   node scripts/trial/seat.mjs        ten of our wallets fill the room. Without the creator it cannot start.
// The server (or anybody else) posts the answer, and after a day every wallet takes its tokens out with scripts/trial/out.mjs.
import { randomInt } from 'node:crypto';
import { maxUint256 } from 'viem';
import { ABI } from '../../shared/chain.js';
import { statusAt, unlockAt } from '../../shared/status.js';
import { assert, book, logsOf, pub, read, send, wallet, zama } from '../lib.mjs';
import { buyOnCurve } from '../openfour.mjs';

const { rooms, token, market } = book(), R = ABI.rooms, E = ABI.erc20, UNIT = 10n ** 12n;
const creator = wallet('DEPLOYER'); // created the token
const room = (id) => read(rooms.address, R, 'getRoom', [id]);
const now = async () => Number((await pub.getBlock()).timestamp);

const opened = await send(creator, rooms.address, R, 'openRoom', [token.address, { goalBps: 500, gather: 86_400, window: 3_600, lock: 86_400, creatorSeat: true }]);
const { id } = logsOf(R, opened, 'RoomOpened')[0].args, { cap, full, seat } = await room(id);
console.log(`room ${id}: full at ${full / 1_000_000n} tokens, at most ${cap / 1_000_000n} from one wallet, the creator brings ${seat / 1_000_000n}`);

const others = Array.from({ length: 9 }, (_, i) => `BOT${i + 1}`).concat('PLAYER');
const bought = cap * UNIT * 11n, held = await read(token.address, E, 'balanceOf', [creator.account.address]);
if (held < bought) await buyOnCurve(creator, market.address, token.address, bought - held);

async function bring(name) {
  const z = await zama(name), me = z.w.account.address;
  if (await read(token.address, E, 'balanceOf', [me]) < (cap + 100_000_000_000n) * UNIT) await send(creator, token.address, E, 'transfer', [me, cap * UNIT]);
  if (await read(token.address, E, 'allowance', [me, rooms.address]) < maxUint256 / 2n) await send(z.w, token.address, E, 'approve', [rooms.address, maxUint256]);
  await send(z.w, rooms.address, R, 'join', [id, cap, ...await z.ballot(rooms.address, randomInt(100) < 80)]); // the choice is forgotten here
}
for (const name of others) await bring(name);
assert(statusAt(await room(id), await now()) === 'Gathering', 'all tokens are there, but the creator is not: the room does not start');
await bring('DEPLOYER');
const last = await room(id);
assert(statusAt(last, await now()) === 'LastCall', 'the creator sat down and the room is full');
console.log(`everybody can leave until ${new Date(last.leaveUntil * 1000).toISOString()}, locked or not it ends by ${new Date(unlockAt(last) * 1000).toISOString()}`);
process.exit(0);
