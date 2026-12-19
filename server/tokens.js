// Facts about a token that never change: name, creator, supply, age. Names are written by strangers: never trust them as HTML.
import { getAddress } from 'viem';
import { ABI, ADDR } from '../shared/chain.js';
import { UNIT_WEI } from '../shared/rules.js';
import { refusal } from './rpc.js';

const CREATED_BLOCK = 16; // this word of OpenFour's own record is the block in which the token was created

/** Without line breaks and without the marks that turn the direction of the text around it. */
const clean = (text, length) => [...text.replace(/[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, ' ').trim()].slice(0, length).join('');

/** When a token was created, or null when no node still has that block. */
export const ageOf = (past, createdBlock) =>
  past((node) => node.getBlock({ blockNumber: BigInt(createdBlock) })).then((block) => Number(block.timestamp), () => null);

/**
 * A plain OpenFour token, or null for any other address.
 * @param {Function} past reads an old block, see `pastReader`
 * @returns {Promise<null | {address: string, name: string, symbol: string, creator: string, vault: string, supplyUnits: string, createdBlock: number, createdAt: number | null}>}
 */
export async function findToken(client, past, address) {
  const market = { address: ADDR.market, abi: ABI.market };
  let info;
  try {
    info = await client.readContract({ ...market, functionName: 'requireStandard', args: [address] });
  } catch (error) {
    if (refusal(error) === null) throw error;
    return null;
  }
  const core = await client.readContract({ ...market, functionName: 'core' });
  const [name, symbol, record] = await client.multicall({
    allowFailure: false,
    contracts: [
      { address, abi: ABI.erc20, functionName: 'name' },
      { address, abi: ABI.erc20, functionName: 'symbol' },
      { address: core, abi: ABI.core, functionName: 'tokens', args: [address] },
    ],
  });
  const createdBlock = Number(record[CREATED_BLOCK]);
  return {
    address: getAddress(address), name: clean(name, 80), symbol: clean(symbol, 30), creator: info.creator, vault: info.vault,
    supplyUnits: String(info.maxSupply / UNIT_WEI), createdBlock, createdAt: await ageOf(past, createdBlock),
  };
}
