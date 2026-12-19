import assert from 'node:assert/strict';
import { test } from 'node:test';
import { amount, parseAmount, percent, short, words } from './format.js';
import { limitsOf, needed, PRACTICE, USUAL } from './rules.js';
import { walletsToExpose } from './secrecy.js';
import { latestUnlock, nextChange, statusAt } from './status.js';

const M = 10n ** 12n; // a million tokens in units
const room = { gatherEnd: 100, leaveUntil: 0, window: 20, lock: 50, practice: false, answer: 0 };

test('a room goes through its states by the clock', () => {
  assert.equal(statusAt(room, 99), 'Gathering');
  assert.equal(statusAt(room, 100), 'NotFull');
  const full = { ...room, leaveUntil: 180 };
  assert.equal(statusAt(full, 179), 'LastCall');
  assert.equal(statusAt(full, 180), 'Deciding');
  assert.equal(statusAt(full, 200), 'Counting');
  assert.equal(statusAt(full, 200 + 86_399), 'Counting');
  assert.equal(statusAt(full, 200 + 86_400), 'NoAnswer');
  assert.equal(statusAt({ ...full, practice: true }, 250), 'NoAnswer');
  assert.equal(statusAt({ ...full, answer: 2 }, 210), 'NotEnough');
  assert.equal(statusAt({ ...full, answer: 1 }, 249), 'Locked');
  assert.equal(statusAt({ ...full, answer: 1 }, 250), 'Unlocked');
  assert.equal(nextChange({ ...full, answer: 1 }, 210), 250);
  assert.equal(nextChange({ ...full, answer: 2 }, 210), null);
  assert.equal(latestUnlock(room, 10), 100 + 3600 + 70);
  assert.equal(latestUnlock(full, 10), 100 + 3600 + 70);
  assert.equal(latestUnlock(full, 150), 250);
  assert.equal(latestUnlock(full, 190), 250);
});

test('the limits are those of the contract', () => {
  assert.deepEqual(limitsOf(1000n * M, USUAL), { goal: 100n * M, full: 150n * M, cap: 15n * M, least: 150_000_000_000n, seat: 0n });
  assert.equal(limitsOf(1000n * M, { ...USUAL, creatorSeat: true }).seat, 10n * M);
  assert.equal(limitsOf(1000n * M, { ...USUAL, goalBps: 500, creatorSeat: true }).seat, 7_500_000_000_000n);
  assert.equal(limitsOf(1000n * M, PRACTICE).full, 150_000n * 1_000_000n);
  assert.equal(needed(150n * M), 100n * M);
  assert.equal(needed(100n), 67n);
});

/** Tries every set of ballots: is there one that fits the answer, with this vote of `me`, whatever the group knows? */
function certain(all, me, group, answer) {
  const total = all.reduce((a, b) => a + b, 0n);
  for (let known = 0; known < 1 << group.length; known++) {
    const seen = new Set();
    for (let bits = 0; bits < 1 << all.length; bits++) {
      if (group.some((who, i) => ((bits >> who) & 1) !== ((known >> i) & 1))) continue;
      const lock = all.reduce((sum, units, i) => ((bits >> i) & 1 ? sum + units : sum), 0n);
      if ((lock >= needed(total)) === (answer === 'yes')) seen.add((bits >> me) & 1);
    }
    if (seen.size === 1) return true; // with these ballots of the group the one of `me` is certain
  }
  return false;
}
function* groups(from, size) {
  if (!size) { yield []; return; }
  for (let i = 0; i <= from.length - size; i++) for (const rest of groups(from.slice(i + 1), size - 1)) yield [from[i], ...rest];
}

test('walletsToExpose is never higher than what trying everything finds', () => {
  let seed = 7, exact = 0;
  const random = (n) => (seed = (seed * 48_271) % 2_147_483_647) % n;
  for (let round = 0; round < 25; round++) {
    const all = Array.from({ length: 4 + random(4) }, () => BigInt(1 + random(30)));
    for (const answer of ['yes', 'no']) {
      const me = random(all.length), others = all.map((_, i) => i).filter((i) => i !== me);
      let least = null;
      for (let size = 0; size <= others.length && least === null; size++) for (const group of groups(others, size)) if (certain(all, me, group, answer)) { least = size; break; }
      const said = walletsToExpose(others.map((i) => all[i]), all[me], answer);
      assert.ok(said === null ? least === null : least === null || said <= least, `${all} me ${me} ${answer}: ${said}, ${least}`);
      exact += said === least;
    }
  }
  assert.ok(exact > 30, `${exact} of 50 are exact`);
});

test('in a full room two wallets together can never be certain', () => {
  const nine = Array(9).fill(15n * M);
  assert.equal(walletsToExpose(nine, 15n * M, 'yes'), 3);
  assert.equal(walletsToExpose(nine, 15n * M, 'no'), 6);
});

test('numbers and durations in words', () => {
  assert.equal(amount(25_000_000_000n), '25,000');
  assert.equal(parseAmount('1,000.5'), 1_000_500_000n);
  assert.equal(parseAmount('1,5'), null);
  assert.equal(percent(150n * M, 1000n * M), '15%');
  assert.equal(words(9000), '2 hours 30 minutes');
  assert.equal(short(65), '1m 05s');
});
