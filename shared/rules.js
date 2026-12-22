// The numbers of a room, computed as the contract does it. Amounts are BigInt units, a millionth of a token.
import { ceilDiv } from './format.js';

export const UNIT_WEI = 10n ** 12n;
const DAY = 86_400, HOUR = 3_600;

/** What somebody may choose when opening a room. */
export const CHOICES = {
  goalBps: [500, 1000, 2000, 3000],
  gather: [DAY, 3 * DAY, 7 * DAY],
  window: [HOUR, 12 * HOUR, 24 * HOUR],
  lock: [DAY, 3 * DAY, 7 * DAY],
};
export const USUAL = { goalBps: 1000, gather: 3 * DAY, window: 12 * HOUR, lock: 7 * DAY, creatorSeat: false };
export const PRACTICE = { goalBps: 1, gather: 1800, window: 90, lock: 300, creatorSeat: false };
const SEAT_BPS = 100n;
/** Wei for a whole practice: join, one new ballot, take out. The gas we measured at 0.1 gwei and a fifth more. */
export const GAME_GAS = 110n * 10n ** 12n;

/** The limits of a room that would be opened now. */
export function limitsOf(supplyUnits, { goalBps, creatorSeat }) {
  const supply = BigInt(supplyUnits), goal = ceilDiv(supply * BigInt(goalBps), 10_000n), full = ceilDiv(goal * 3n, 2n);
  const cap = ceilDiv(full, 10n), onePercent = ceilDiv(supply * SEAT_BPS, 10_000n);
  return { goal, full, cap, least: full / 1000n, seat: !creatorSeat ? 0n : onePercent < cap ? onePercent : cap };
}

/** How many tokens in the room must say lock. */
export const needed = (total) => ceilDiv(BigInt(total) * 2n, 3n);
