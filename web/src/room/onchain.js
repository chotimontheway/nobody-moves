// The room straight from the contract. What counts is there, so the page works without our server too.
import { ABI, ADDR } from '../../../shared/chain.js';
import { UNIT_WEI } from '../../../shared/rules.js';
import { Problem } from '../errors.js';
import { chain } from '../wallet.js';

const rooms = { address: ADDR.rooms, abi: ABI.rooms };
const NOBODY = /^0x0{40}$/;

export const readRoom = (id) => chain.readContract({ ...rooms, functionName: 'getRoom', args: [BigInt(id)] });

/** How many wallets left early and are not off the encrypted count yet. */
export const unsettled = (id) => chain.readContract({ ...rooms, functionName: 'unsettled', args: [BigInt(id)] });

/** What this wallet has in the room, in its pocket, and what the room may take: units, units, token wei. */
export async function readMine(room, wallet) {
  const token = { address: room.token.address, abi: ABI.erc20 };
  const [member, balance, allowance] = await Promise.all([
    chain.readContract({ ...rooms, functionName: 'getMember', args: [BigInt(room.id), wallet] }),
    chain.readContract({ ...token, functionName: 'balanceOf', args: [wallet] }),
    chain.readContract({ ...token, functionName: 'allowance', args: [wallet, ADDR.rooms] }),
  ]);
  return { units: member.units, balance: balance / UNIT_WEI, allowance };
}

const TERMS = ['gatherEnd', 'window', 'lock', 'practice', 'full', 'cap', 'least', 'seat'];
/** Throws when the contract has other terms than the ones that the visitor has read on the page. */
export async function checkTerms(room) {
  const real = await readRoom(room.id);
  if (real.token !== room.token.address || TERMS.some((key) => String(real[key]) !== String(room[key]))) {
    throw new Problem('The contract has other terms for this room than this page shows. Nothing was sent. Reload the page.', { title: 'Stop.', kind: 'terms' });
  }
}

/** The answer for a page when our server is down: the room without its list of members. Null when there is no such room. */
export async function fromChain(id) {
  const real = await readRoom(id);
  if (NOBODY.test(real.token)) return null;
  const token = { address: real.token, abi: ABI.erc20 }, { creator } = real;
  const [name, symbol, supply, seated, block] = await Promise.all([
    ...['name', 'symbol', 'totalSupply'].map((functionName) => chain.readContract({ ...token, functionName })),
    chain.readContract({ ...rooms, functionName: 'getMember', args: [BigInt(id), creator] }), chain.getBlock(),
  ]);
  return {
    now: Number(block.timestamp), members: null, events: null, split: null,
    room: { ...real, id, token: { address: real.token, name, symbol, creator, supplyUnits: String(supply / UNIT_WEI) }, creatorUnits: seated.units, answeredAt: null },
  };
}
