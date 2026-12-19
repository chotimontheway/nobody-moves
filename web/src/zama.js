// Sealing ballots on the visitor's own device, and asking Zama for the one public answer.
// Heavy: load it with `import('./zama.js')`, never statically.
import { MemoryStorage, ZamaSDK, isRetryable, retryAfterSeconds } from '@zama-fhe/sdk';
import { createConfig } from '@zama-fhe/sdk/viem';
import { web } from '@zama-fhe/sdk/web';
import { bscTestnet } from '@zama-fhe/sdk/chains';
import workerUrl from '@zama-fhe/sdk/encrypt.worker.js?worker&url';
import { ADDR, RPC_URL } from '../../shared/chain.js';
import { Problem } from './errors.js';
import { chain, wallet } from './wallet.js';

const network = { ...bscTestnet, network: RPC_URL };

const pause = (seconds) => new Promise((done) => setTimeout(done, seconds * 1000));

const PATIENCE = 8_000; // milliseconds without a new byte, times the number of the try

let lastByte = 0; // when something last arrived, in whichever download
/**
 * Downloads one of our own large files. A connection can break without a word, and then the browser waits a minute or
 * more for it. So a download that stands still is started again. All of them share one line: while another one still
 * gets something, this one only waits for its turn.
 * @returns {Promise<Blob>}
 */
async function download(url) {
  for (let i = 1; ; i++) {
    const stop = new AbortController(), start = Date.now();
    const watch = setInterval(() => { if (Date.now() - Math.max(start, lastByte) > i * PATIENCE) stop.abort(); }, 1000);
    try {
      const answer = await fetch(url, { signal: stop.signal }), parts = [];
      if (!answer.ok) throw new Error(`${url}: ${answer.status}`);
      for (const reader = answer.body.getReader(); ;) {
        const { done, value } = await reader.read();
        if (done) return new Blob(parts, { type: answer.headers.get('content-type') });
        lastByte = Date.now();
        parts.push(value);
      }
    } catch {
      if (i >= 5) throw new Problem('Encrypting needs some large files from this site, and they did not arrive. Your tokens have not moved. Check your connection and try again.', { title: 'The download did not finish.' });
      await pause(i);
    } finally {
      clearInterval(watch);
    }
  }
}

/** One result for this tab. After a failure the next use tries again. */
const once = (load) => {
  let result;
  return () => (result ??= load().catch((error) => { result = undefined; throw error; }));
};

/**
 * Zama's public key and parameters (4.6 MB) from our own address, because the original download can take minutes.
 * The SDK checks their hashes against Zama's contract before it uses them.
 */
async function loadKey() {
  const get = (name) => download(`/fhe/97/${name}`), bytes = async (name) => new Uint8Array(await (await get(name)).arrayBuffer());
  const { keyId, crsId } = JSON.parse(await (await get('meta.json')).text());
  const [key, crs] = await Promise.all([bytes(`${keyId}.pk.bin`), bytes(`${crsId}.crs.bin`)]);
  return {
    publicKeyBytes: { id: keyId, bytes: key },
    crsBytes: { id: crsId, capacity: 2048, bytes: crs },
    metadata: { relayerUrl: network.relayerUrl, chainId: network.id },
  };
}
const ourKey = once(loadKey);

/** The worker that encrypts is another 5 MB, one file. This gives its address in this tab. */
const ourWorker = once(async () => URL.createObjectURL(await download(workerUrl)));

/** Gets everything that encrypting needs, while the visitor still reads. */
export function warmUp() {
  for (const get of [ourKey, ourWorker]) get().catch(() => { /* whoever encrypts tries again, and is told */ });
}

/** How long the worker may take to start, in milliseconds. After that the page itself encrypts, and stands still meanwhile. */
const WORKER_START = 30_000;

const create = (fheEncryptionKey, offloadWorker = workerUrl) => new ZamaSDK(createConfig({
  chains: [network], publicClient: chain, walletClient: wallet.client, ...(wallet.provider && { ethereum: wallet.provider }), storage: new MemoryStorage(),
  clearCredentialsOnWalletChange: false,
  relayers: { [network.id]: web({ timeout: 180_000, offloadWorker, offloadTimeouts: { spawn: WORKER_START }, ...(fheEncryptionKey && { fheEncryptionKey }) }) },
}));

// Two tools for one wallet. Only sealing needs the big key, so opening an answer does not wait for its download.
let tools = {}; // { address, reader, writer }

function toolsOf(address) {
  if (tools.address !== address) {
    tools.reader?.terminate();
    tools.writer?.terminate();
    tools = { address };
  }
  return tools;
}
function reader() {
  const own = toolsOf(wallet.address);
  return (own.reader ??= create());
}
async function writer() {
  const [key, offloadWorker] = await Promise.all([ourKey(), ourWorker()]), own = toolsOf(wallet.address);
  return (own.writer ??= create(key, offloadWorker));
}

/** Again after a hiccup of Zama's service. Nothing here sends a transaction. */
async function retry(work, tries = 3) {
  for (let i = 1; ; i++) {
    try {
      return await work();
    } catch (error) {
      const down = error.code === 'RELAYER_REQUEST_FAILED' && (error.statusCode === undefined || error.statusCode >= 500);
      if (i >= tries || !(down || isRetryable(error))) throw error;
      await pause(retryAfterSeconds(error) ?? 2 ** i);
    }
  }
}

/**
 * Seals one ballot for the room contract and this wallet. A yes and a no take the same steps and give results of the
 * same size.
 * @param {boolean} lock
 * @returns {Promise<[handle: string, proof: string]>} the two arguments that the contract wants
 */
export async function seal(lock) {
  const zama = await writer();
  const { encryptedValues: [handle], inputProof } = await retry(() =>
    zama.encrypt({ values: [{ value: lock, type: 'ebool' }], contractAddress: ADDR.rooms, userAddress: wallet.address }));
  return [handle, inputProof];
}

/** Zama's answer to everybody about the one value that a room made public. It may need some seconds after the block. */
export async function publicAnswer(handle) {
  const zama = reader(), end = Date.now() + 180_000;
  for (let i = 1; ; i++) {
    try {
      const { clearValues, decryptionProof } = await zama.decryption.decryptPublicValues([handle]);
      return { enough: clearValues[handle], proof: decryptionProof };
    } catch (error) {
      if (i >= 12 || Date.now() > end) throw error;
      await pause(3);
    }
  }
}
