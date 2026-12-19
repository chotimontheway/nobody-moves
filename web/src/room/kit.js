// Whether a wallet can play in a practice room already, or needs a kit first.
import { ABI, ADDR } from '../../../shared/chain.js';
import { PRACTICE, UNIT_WEI, limitsOf } from '../../../shared/rules.js';
import { FEE } from '../gate.js';
import { chain } from '../wallet.js';

/** Enough tokens for the largest deposit, and enough test BNB for the whole practice. */
export async function mayJoin(address) {
  const token = { address: ADDR.token, abi: ABI.erc20 };
  const [balance, supply, gas] = await Promise.all([
    chain.readContract({ ...token, functionName: 'balanceOf', args: [address] }), chain.readContract({ ...token, functionName: 'totalSupply' }), chain.getBalance({ address }),
  ]);
  return balance / UNIT_WEI >= limitsOf(supply / UNIT_WEI, PRACTICE).cap && gas >= FEE.game;
}
