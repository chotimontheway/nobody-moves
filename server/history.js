// Old blocks. Our node may have thrown them away: some machines behind the free public one keep only about 75 minutes.
// Then a second free node answers. It keeps everything, but takes few requests, and 1,000 blocks of events at once.
// For old events of some addresses the first node then says "there are none", which is not true. So the indexer never asks it for them.
import { createPublicClient, http } from 'viem';
import { bscTestnet } from 'viem/chains';

const HISTORY_URL = 'https://97.rpc.thirdweb.com';
export const HISTORY_CHUNK = 1_000; // blocks
const PAUSE = 1_500, LONGEST_LINE = { ours: 15_000, visitors: 5_000 }; // milliseconds

/** Did the node answer that it no longer has this block? Each kind of node says it in its own words. */
export const isForgotten = (error) => /pruned|missing trie node|unknown state|historical state/i.test(`${error.message} ${error.details ?? ''}`);

/**
 * The second node, for our own work and for questions of visitors. All requests wait in one line. When it is long a
 * request fails at once and is tried again later. Visitors give up sooner, so they can never keep our own work out.
 */
export function historyClients(url = HISTORY_URL) {
  let next = 0;
  const clientFor = (longest) => {
    const fetchFn = async (...request) => {
      const now = Date.now(), wait = Math.max(0, next - now);
      if (wait > longest) throw new Error('too many questions about old blocks');
      next = now + wait + PAUSE;
      await new Promise((done) => setTimeout(done, wait));
      return fetch(...request);
    };
    return createPublicClient({ chain: bscTestnet, transport: http(url, { retryCount: 2, timeout: 30_000, fetchFn }) });
  };
  return { ours: clientFor(LONGEST_LINE.ours), visitors: clientFor(LONGEST_LINE.visitors) };
}

/** Reads with our node, and with the second one when ours has forgotten. @returns {(read: (node: object) => Promise<any>) => Promise<any>} */
export const pastReader = (client, history) => async (read) => {
  try {
    return await read(client);
  } catch (error) {
    if (!history || !isForgotten(error)) throw error;
    return read(history);
  }
};
