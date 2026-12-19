// Sealing ballots on the visitor's own device, and asking Zama for the one public answer.
// Heavy: load it with `import('./zama.js')`, never statically.
import { MemoryStorage, ZamaSDK, isRetryable, retryAfterSeconds } from '@zama-fhe/sdk';
import { createConfig } from '@zama-fhe/sdk/viem';
import { web } from '@zama-fhe/sdk/web';
import { bscTestnet } from '@zama-fhe/sdk/chains';
import workerUrl from '@zama-fhe/sdk/encrypt.worker.js?worker&url';
import { ADDR, RPC_URL } from '../../shared/chain.js';
import { chain, wallet } from './wallet.js';

const network = { ...bscTestnet, network: RPC_URL };

/**
 * Zama's public key and parameters (4.6 MB) from our own address, because the original download can take minutes.
 * The SDK checks their hashes against Zama's contract before it uses them. Without them it downloads its own.
 */
async function loadKey() {
  const get = async (name) => {
    const answer = await fetch(`/fhe/97/${name}`);
    if (!answer.ok) throw new Error(`${name}: ${answer.status}`);
    return answer;
  };
  const bytes = async (name) => new Uint8Array(await (await get(name)).arrayBuffer());
  const { keyId, crsId } = await (await get('meta.json')).json();
  const [key, crs] = await Promise.all([bytes(`${keyId}.pk.bin`), bytes(`${crsId}.crs.bin`)]);
  return {
    publicKeyBytes: { id: keyId, bytes: key },
    crsBytes: { id: crsId, capacity: 2048, bytes: crs },
    metadata: { relayerUrl: network.relayerUrl, chainId: network.id },
  };
}
let key;
/** One download for this tab. After a failure the next use tries again. */
const ourKey = () => { key ??= loadKey().catch(() => { key = undefined; }); return key; };

/** The worker that encrypts is another 5 MB. Fetched early it comes from the cache of the browser when it is needed. */
let isWarm = false;
export function warmUp() {
  ourKey();
  if (isWarm) return;
  isWarm = true;
  fetch(workerUrl).then((answer) => answer.arrayBuffer()).catch(() => { isWarm = false; });
}

/** How long the worker may take to load, in milliseconds. After that the page itself encrypts, and stands still meanwhile. */
const WORKER_LOAD = 60_000;

let tool; // for one wallet
async function sdk() {
  const fheEncryptionKey = await ourKey();
  if (tool?.address !== wallet.address) {
    tool?.terminate();
    tool = new ZamaSDK(createConfig({
      chains: [network], publicClient: chain, walletClient: wallet.client, ...(wallet.provider && { ethereum: wallet.provider }), storage: new MemoryStorage(),
      clearCredentialsOnWalletChange: false,
      relayers: { [network.id]: web({ timeout: 180_000, offloadWorker: workerUrl, offloadTimeouts: { spawn: WORKER_LOAD }, ...(fheEncryptionKey && { fheEncryptionKey }) }) },
    }));
    tool.address = wallet.address;
  }
  return tool;
}

const pause = (seconds) => new Promise((done) => setTimeout(done, seconds * 1000));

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
  const zama = await sdk();
  const { encryptedValues: [handle], inputProof } = await retry(() =>
    zama.encrypt({ values: [{ value: lock, type: 'ebool' }], contractAddress: ADDR.rooms, userAddress: wallet.address }));
  return [handle, inputProof];
}

/** Zama's answer to everybody about the one value that a room made public. It may need some seconds after the block. */
export async function publicAnswer(handle) {
  const zama = await sdk();
  for (let i = 1; ; i++) {
    try {
      const { clearValues, decryptionProof } = await zama.decryption.decryptPublicValues([handle]);
      return { enough: clearValues[handle], proof: decryptionProof };
    } catch (error) {
      if (i >= 12) throw error;
      await pause(3);
    }
  }
}
