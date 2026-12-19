// Takes the tokens of all our wallets out of a room that is over.   node scripts/trial/out.mjs 3
import { ABI } from '../../shared/chain.js';
import { assert, book, read, send, wallet } from '../lib.mjs';

const id = BigInt(process.argv[2]), { rooms } = book();
for (const name of [...Array.from({ length: 9 }, (_, i) => `BOT${i + 1}`), 'PLAYER', 'DEPLOYER']) {
  const w = wallet(name), { units } = await read(rooms.address, ABI.rooms, 'getMember', [id, w.account.address]);
  if (units) await send(w, rooms.address, ABI.rooms, 'takeOut', [id]);
}
assert((await read(rooms.address, ABI.rooms, 'getRoom', [id])).total === 0n, `room ${id} is empty`);
process.exit(0);
