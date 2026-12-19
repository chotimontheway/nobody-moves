// How well a ballot is hidden after the one public answer, computed from what everybody can see: who brought how much.
import { needed } from './rules.js';

/**
 * The least number of other wallets that would have to put their own ballots together, with the worst luck for this one,
 * to be CERTAIN how it voted. Never too high, so "at least" is true. null: not even all of them can.
 *
 * Answer yes: a no of this wallet is ruled out only when it and the no votes of the group would be more than a yes allows.
 * Answer no: a lock vote of this wallet is ruled out only when it and the lock votes of the group would have been enough.
 * Before the answer nobody knows anything. In a full room two wallets together are never enough, because of the cap.
 * @param {bigint[]} others what each other wallet has in the room
 * @param {bigint} mine
 * @param {'yes'|'no'} answer
 */
export function walletsToExpose(others, mine, answer) {
  const total = others.reduce((sum, units) => sum + units, mine), enough = needed(total);
  const limit = answer === 'yes' ? total - enough : enough - 1n; // above this the ballot is certain
  let sum = mine;
  if (sum > limit) return 0;
  for (const [i, units] of [...others].sort((a, b) => (b > a ? 1 : b < a ? -1 : 0)).entries()) {
    sum += units;
    if (sum > limit) return i + 1;
  }
  return null;
}
