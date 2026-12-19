// Where the whole supply of a token is right now, read from the chain at one block.
import { getAddress } from 'viem';
import { ABI, ADDR } from '../shared/chain.js';
import { UNIT_WEI } from '../shared/rules.js';

const FRESH_MS = 20_000, REMEMBERED = 1_000;

/** @param {{client: import('viem').PublicClient, now?: () => number}} parts */
export function createSplit({ client, now = Date.now }) {
  const known = new Map(); // token, room and its total -> { at, split: a promise }

  async function read({ address, creator, vault, supplyUnits }, roomId) {
    const balanceOf = (owner) => ({ address, abi: ABI.erc20, functionName: 'balanceOf', args: [owner] });
    const contracts = [balanceOf(ADDR.rooms), balanceOf(vault), balanceOf(creator)];
    if (roomId) contracts.push({ address: ADDR.rooms, abi: ABI.rooms, functionName: 'getRoom', args: [BigInt(roomId)] });
    const [inRooms, unsold, ofCreator, room] = await client.multicall({ allowFailure: false, contracts });

    // Rounding down leaves the crumbs to `others`, so the parts always add up.
    const inRoom = room?.total ?? 0n, parts = { inRoom, otherRooms: inRooms / UNIT_WEI - inRoom, unsold: unsold / UNIT_WEI, creator: ofCreator / UNIT_WEI };
    const others = Object.values(parts).reduce((left, units) => left - units, BigInt(supplyUnits));
    return Object.fromEntries(Object.entries({ ...parts, others }).map(([name, units]) => [name, String(units)]));
  }

  /**
   * @param {{address: string, creator: string, vault: string, supplyUnits: string}} token
   * @param {{id: number, total: string} | null} [room] the one that the visitor looks at. A change in it is shown at once
   * @param {() => boolean} [mayRead] asked before a read from the node
   * @returns {Promise<object | null>} null when the chain does not answer, or when it may not be asked
   */
  return function splitOf(token, room, mayRead = () => true) {
    const key = `${getAddress(token.address)} ${room?.id} ${room?.total}`, last = known.get(key);
    if (last && now() - last.at < FRESH_MS) return last.split;
    if (!mayRead()) return last?.split ?? null;
    if (known.size >= REMEMBERED) known.clear();
    const split = read(token, room?.id).catch(() => { known.delete(key); return null; });
    known.set(key, { at: now(), split });
    return split;
  };
}
