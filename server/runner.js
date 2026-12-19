// Opens the one public answer of a room as soon as its ballots are final. Anyone may do this, so somebody else can be
// faster: that is fine. A room in this state is never empty, because it was full when the last call ended.
import { parseEventLogs, zeroHash } from 'viem';
import { ABI, ADDR } from '../shared/chain.js';
import { ANSWER, statusAt } from '../shared/status.js';
import { brief, log, refusal } from './rpc.js';
import { WE_ANSWER, timesOf } from './store.js';

const AT_ONCE = 20n; // Rooms.SETTLE_AT_ONCE: close takes that many wallets off the tally itself
const ROOMS = { address: ADDR.rooms, abi: ABI.rooms };
const HURRY_MS = 60_000, STEP_MS = 2_000, SLOWEST_MS = 600_000;

/**
 * @param {{client: import('viem').PublicClient, store: object, wallet: {send: Function},
 *   reveal: (handle: string) => Promise<{enough: boolean, proof: string}>, host?: string}} parts
 *   host: the wallet whose practice rooms we answer. Those of strangers would only cost us gas
 */
export function createRunner({ client, store, wallet, reveal, host = null }) {
  const plans = new Map(); // room -> { since, next, busy }, in ms. Lost on a restart, then it simply starts again.

  async function finish(id) {
    const args = [BigInt(id)], ask = (functionName) => ({ ...ROOMS, functionName, args });
    const [room, left] = await client.multicall({ allowFailure: false, contracts: [ask('getRoom'), ask('unsettled')] });
    if (room.answer !== ANSWER.none || !room.leaveUntil) return; // somebody was faster, or the room gathers again

    let handle = room.enough;
    if (handle === zeroHash) {
      for (let rest = left; rest > AT_ONCE; rest -= AT_ONCE) await wallet.send(ask('settle'));
      const { logs } = await wallet.send(ask('close'));
      handle = parseEventLogs({ abi: ABI.rooms, logs, eventName: 'CountStarted' })[0].args.enough;
      log(`room ${id}: counting`);
    }
    const { enough, proof } = await reveal(handle);
    const { transactionHash } = await wallet.send({ ...ROOMS, functionName: 'postAnswer', args: [BigInt(id), enough, proof] });
    log(`room ${id}: posted "${enough ? 'lock' : 'no'}"`, transactionHash);
  }

  /**
   * Starts what is due, by our own clock: the times of a full room are known long before. Quick in the first minute,
   * then slower and slower, until an answer would not count any more. Waiting for what it returns is not needed and
   * would let one slow room hold up the others.
   */
  function round() {
    const now = Date.now(), sec = Math.floor(now / 1000);
    const due = store.all(`SELECT * FROM rooms WHERE answer = 0 AND leave_until > 0 AND leave_until + window <= ?1 AND leave_until + window + 86400 > ?1 AND ${WE_ANSWER}`, sec, host)
      .filter((row) => statusAt(timesOf(row), sec) === 'Counting');
    for (const id of plans.keys()) if (!due.some((row) => row.id === id)) plans.delete(id);

    return Promise.all(due.map(async ({ id }) => {
      const plan = plans.get(id) ?? { since: now, next: now, busy: false };
      plans.set(id, plan);
      if (plan.busy || now < plan.next) return;
      plan.busy = true;
      try {
        await finish(id);
        plan.next = Date.now() + 15_000; // the indexer needs a moment to see it
      } catch (error) {
        const waited = Date.now() - plan.since;
        plan.next = Date.now() + (waited < HURRY_MS ? STEP_MS : Math.min(waited / 4, SLOWEST_MS));
        // WrongStatus: the chain's clock is a moment behind ours, or somebody was faster. So is AlreadyCounting.
        if (!['WrongStatus', 'AlreadyCounting'].includes(refusal(error))) log(`room ${id}: no answer posted yet:`, error.name, brief(error));
      }
      plan.busy = false;
    }));
  }

  return { round };
}
