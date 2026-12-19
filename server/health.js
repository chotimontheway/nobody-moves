// What needs a person: an empty gas wallet, a room nobody answers, a chain that stands still. GET /v1/health shows it to a
// watcher outside, and the log gets a line when it changes.
import { formatEther, parseEther } from 'viem';
import { amount, words } from '../shared/format.js';
import { statusAt, decideAt } from '../shared/status.js';
import { log } from './rpc.js';
import { WE_ANSWER, timesOf } from './store.js';

const OLD_CHAIN = 120, LATE_ANSWER = 300, LATE_PRACTICE = 90, LATE_FACTS = 900; // seconds
const OLD_EVENTS = 2_000; // blocks, about 15 minutes

/** Less than this in a wallet of ours needs a person. Bots and the runner are filled up by the host before that. */
const LOW_GAS = { host: parseEther('0.0015'), runner: parseEther('0.0002'), bot: parseEther('0.0001') };

/**
 * @param {{store: object, client: import('viem').PublicClient, isRelayerUp: () => boolean,
 *   wallets: {role: 'host' | 'runner' | 'bot', address: string}[], stock?: () => Promise<{units: bigint, low: bigint}>}} parts
 *   stock: the test tokens that the host can give away
 */
export function createHealth({ store, client, isRelayerUp, wallets, stock }) {
  let problems = ['Not checked yet.'], known = null;
  const host = wallets.find(({ role }) => role === 'host')?.address ?? null;

  /** Runs once a minute. When the chain does not answer, the age of our data says so. */
  async function round() {
    const now = Math.floor(Date.now() / 1000), found = new Map(); // what it is about -> a sentence. Its numbers may change each minute
    for (const { role, address } of wallets) {
      const wei = await client.getBalance({ address });
      if (wei < LOW_GAS[role]) found.set(address, `The ${role} ${address} holds only ${formatEther(wei)} tBNB.`);
    }
    const tokens = await stock?.();
    if (tokens && tokens.units < tokens.low) found.set('tokens', `The host has only ${amount(tokens.units, { digits: 0 })} test tokens left to give away.`);

    const late = store.all(`SELECT * FROM rooms WHERE answer = 0 AND leave_until > 0 AND leave_until + window < ?1 AND ${WE_ANSWER}`, now, host)
      .map((row) => ({ id: row.id, practice: row.practice, status: statusAt(timesOf(row), now), since: decideAt(timesOf(row)) }))
      .find(({ practice, status, since }) => status === 'Counting' && now - since > (practice ? LATE_PRACTICE : LATE_ANSWER));
    if (late) found.set(`answer ${late.id}`, `Room ${late.id} has waited for its answer for ${words(now - late.since)}.`);

    const behind = store.head().block - (store.meta('events') ?? 0);
    if (behind > OLD_EVENTS) found.set('history', `The history of the rooms is ${behind} blocks behind.`);
    const puzzle = store.one('SELECT min(id) AS id FROM rooms WHERE NOT whole').id;
    if (puzzle !== null && (store.meta('rewindPause') ?? 0) > LATE_FACTS) found.set('events', `Room ${puzzle} has events that no node gives us.`);
    if (!isRelayerUp()) found.set('relayer', "Zama's relayer does not answer.");

    problems = [...found.values()];
    const about = [...found.keys()].join();
    if (about !== known) log(problems.length ? `ALARM: ${problems.join(' ')}` : 'all is well');
    known = about;
  }

  function state() {
    const { block, time } = store.head(), lagSeconds = Math.max(0, Math.floor(Date.now() / 1000) - time);
    return { ok: lagSeconds < OLD_CHAIN && !problems.length, block, blockTime: time, lagSeconds, relayerOk: isRelayerUp(), problems };
  }

  return { round, state };
}
