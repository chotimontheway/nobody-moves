// The whole promise on the real network, in practice rooms: ten wallets vote in secret, one bit comes out.
//   node scripts/trial/practice.mjs 7          seven of ten say lock: the room is locked for five minutes
//   node scripts/trial/practice.mjs 6          one short: everybody takes everything back
//   node scripts/trial/practice.mjs 7 recast   as 7, then one wallet changes its ballot to no in the last moment
// It also tries to break the rules: a flipped answer, another room's answer, reading a ballot, leaving too late.
import { maxUint256, zeroHash } from 'viem';
import { ABI } from '../../shared/chain.js';
import { assert, book, logsOf, pub, read, send, sleep, wallet, zama } from '../lib.mjs';

const yes = Number(process.argv[2] ?? 7), recast = process.argv[3] === 'recast';
const { rooms, token } = book(), R = ABI.rooms;
const NAMES = [...Array.from({ length: 9 }, (_, i) => `BOT${i + 1}`), 'PLAYER'];
const STATUS = ['None', 'Gathering', 'LastCall', 'Deciding', 'Counting', 'Locked', 'Unlocked', 'NotEnough', 'NotFull', 'NoAnswer'];
const room = (id) => read(rooms.address, R, 'getRoom', [id]);
const status = async (id) => STATUS[await read(rooms.address, R, 'statusOf', [id])];
const balance = (who) => read(token.address, ABI.erc20, 'balanceOf', [who]);
const refused = async (w, functionName, args, name) => {
  try { await pub.simulateContract({ account: w.account, address: rooms.address, abi: R, functionName, args }); } catch (error) { return error.message.includes(name); }
  return false;
};
const until = async (id, wanted) => { while ((await status(id)) !== wanted) await sleep(2000); };
const took = {};
const timed = async (name, work) => { const t = Date.now(), out = await work(); (took[name] ??= []).push((Date.now() - t) / 1000); return out; };

const people = [];
for (const name of NAMES) people.push({ name, z: await zama(name) });
const [first] = people, me = (p) => p.z.w.account.address;
for (const p of people) {
  if (await read(token.address, ABI.erc20, 'allowance', [me(p), rooms.address]) < maxUint256 / 2n) await send(p.z.w, token.address, ABI.erc20, 'approve', [rooms.address, maxUint256]);
}
const before = await Promise.all(people.map((p) => balance(me(p))));

const opened = await send(first.z.w, rooms.address, R, 'openPracticeRoom', [token.address]);
const { id } = logsOf(R, opened, 'RoomOpened')[0].args, { cap, full } = await room(id);
console.log(`room ${id}: full at ${full / 1_000_000n} tokens, at most ${cap / 1_000_000n} from one wallet`);

for (const [i, p] of people.entries()) {
  const [ballot, proof] = await timed('encrypt', () => p.z.ballot(rooms.address, i < yes));
  if (i === 1) assert(await refused(p.z.w, 'join', [id, cap + 1n, ballot, proof], 'BadAmount'), 'more than the cap is refused');
  if (i === 1) assert(await refused(p.z.w, 'join', [id, cap, zeroHash, '0x'], 'NoProof'), 'a ballot that is not sealed is refused');
  if (i === 2) assert(await refused(first.z.w, 'changeBallot', [id, ballot, proof], ''), 'the sealed ballot of somebody else is refused');
  took.joinGas = Number((await send(p.z.w, rooms.address, R, 'join', [id, cap, ballot, proof])).gasUsed);
}
assert((await status(id)) === 'LastCall', 'the tenth deposit filled the room');
// One wallet leaves in the last call and comes back, so the room gathers again and fills again.
await send(people[9].z.w, rooms.address, R, 'takeOut', [id]);
assert((await status(id)) === 'Gathering', 'somebody left in the last call: the room gathers again');
assert((await room(id)).leaveUntil === 0, 'and its clock is gone');
took.rejoinGas = Number((await send(people[9].z.w, rooms.address, R, 'join', [id, cap, ...await people[9].z.ballot(rooms.address, 9 < yes)])).gasUsed);
await until(id, 'Deciding');
if (recast) await send(first.z.w, rooms.address, R, 'changeBallot', [id, ...await first.z.ballot(rooms.address, false)]);
assert(await refused(first.z.w, 'takeOut', [id], 'WrongStatus'), 'nobody leaves a full room');
const { counted } = await read(rooms.address, R, 'getMember', [id, me(first)]), { tally } = await room(id);
for (const [what, handle] of [['own ballot', counted], ['tally', tally]]) {
  let shut = false;
  try { await first.z.decrypt(rooms.address, handle); } catch (error) { shut = true; console.log(`    ${error.name}: ${error.message.slice(0, 120)}`); }
  assert(shut, `a member cannot read the ${what}`);
  shut = false;
  try { await first.z.reveal(handle); } catch { shut = true; }
  assert(shut, `and nobody can have the ${what} opened in public`);
}
await until(id, 'Counting');
await send(people[9].z.w, rooms.address, R, 'close', [id]);
const { enough } = await room(id);
const answer = await timed('answer', async () => { for (let i = 0; ; i++) { try { return await first.z.reveal(enough); } catch (error) { if (i > 40) throw error; await sleep(1500); } } });
const expected = yes - (recast ? 1 : 0) >= 7;
assert(answer.value === expected, `Zama says ${expected ? 'enough' : 'not enough'}`);
assert(await refused(first.z.w, 'postAnswer', [id, !answer.value, answer.proof], 'KMSInvalidSigner'), 'a flipped answer is refused');
await send(people[9].z.w, rooms.address, R, 'postAnswer', [id, answer.value, answer.proof]);
assert((await status(id)) === (expected ? 'Locked' : 'NotEnough'), expected ? 'the room is locked' : 'the room is over');
if (expected) {
  for (const p of people) assert(await refused(p.z.w, 'takeOut', [id], 'WrongStatus'), `${p.name} is locked, whatever the ballot said`);
  await until(id, 'Unlocked');
}
for (const p of people) await send(p.z.w, rooms.address, R, 'takeOut', [id]);
const after = await Promise.all(people.map((p) => balance(me(p))));
assert(after.every((b, i) => b === before[i]), 'every wallet has exactly what it had before');
console.log(took);
process.exit(0);
