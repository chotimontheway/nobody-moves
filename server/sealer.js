// Seals ballots for our bots, in a thread of its own: the mathematics takes seconds and would hold up the whole server.
// The choice is drawn by lot in here, sealed at once like every other ballot, and then forgotten. Nothing but the sealed
// ballot ever leaves this thread: the choice is in no message, no log, no database and no answer of the API.
import { randomInt } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

const LOCK_PERCENT = 72; // how often a bot says lock
const IDLE_MS = 120_000; // then the thread ends and gives its memory back
const LONGEST_MS = 180_000; // for one ballot

export const drawLot = () => randomInt(100) < LOCK_PERCENT;

/**
 * @param {{rpcUrl: string, keyFolder: string}} settings keyFolder: see scripts/refresh-fhe-key.mjs
 * @returns {(wallet: string) => Promise<{ballot: string, proof: string}>} a ballot that only this wallet can use in our room contract
 */
export function createSealer(settings) {
  let worker, idle, asked, line = Promise.resolve(); // asked: the one ballot that is being sealed, { resolve, reject }

  function start() {
    const mine = worker = new Worker(new URL(import.meta.url), { workerData: settings, env: {} }); // it gets no key of ours
    const gone = (error) => {
      if (worker !== mine) return;
      worker = undefined;
      mine.terminate();
      asked?.reject(error);
    };
    mine.unref();
    mine.on('message', ({ error, ...sealed }) => (error ? asked?.reject(new Error(`a ballot could not be sealed: ${error}`)) : asked?.resolve(sealed)));
    mine.on('error', gone);
    mine.on('exit', () => gone(new Error('the thread that seals ballots has stopped')));
    mine.stop = () => gone(new Error('sealing a ballot took too long'));
  }

  async function sealNow(wallet) {
    clearTimeout(idle);
    if (!worker) start();
    const tooLong = setTimeout(worker.stop, LONGEST_MS);
    try {
      return await new Promise((resolve, reject) => {
        asked = { resolve, reject };
        worker.postMessage(wallet);
      });
    } finally {
      asked = undefined;
      clearTimeout(tooLong);
      idle = setTimeout(() => worker?.stop(), IDLE_MS).unref();
    }
  }

  return (wallet) => {
    const sealed = line.then(() => sealNow(wallet));
    line = sealed.catch(() => {});
    return sealed;
  };
}

// ---- inside the thread ----

if (!isMainThread && workerData?.keyFolder) {
  const [{ MemoryStorage, ZamaSDK }, { bscTestnet: zamaChain }, { node }, { createConfig }, { ADDR, publicClient }] = await Promise.all([
    import('@zama-fhe/sdk'), import('@zama-fhe/sdk/chains'), import('@zama-fhe/sdk/node'), import('@zama-fhe/sdk/viem'), import('../shared/chain.js'),
  ]);
  const { rpcUrl, keyFolder } = workerData, chain = { ...zamaChain, network: rpcUrl }, client = publicClient(rpcUrl);

  /** Zama's public key from our own files. Without them the SDK downloads 50 MB from Zama. */
  async function readKey() {
    try {
      const { keyId, crsId } = JSON.parse(await readFile(join(keyFolder, 'meta.json'), 'utf8'));
      const [key, crs] = await Promise.all([readFile(join(keyFolder, `${keyId}.pk.bin`)), readFile(join(keyFolder, `${crsId}.crs.bin`))]);
      return {
        publicKeyBytes: { id: keyId, bytes: new Uint8Array(key) },
        crsBytes: { id: crsId, capacity: 2048, bytes: new Uint8Array(crs) },
        metadata: { relayerUrl: chain.relayerUrl, chainId: chain.id },
      };
    } catch { return undefined; }
  }
  const sdk = readKey().then((fheEncryptionKey) => new ZamaSDK(createConfig({
    chains: [chain], publicClient: client, walletClient: client, storage: new MemoryStorage(), // nothing is signed, so it needs no wallet
    relayers: { [chain.id]: node({ timeout: 60_000, fheEncryptionKey }) }, runtime: { numberOfThreads: Math.min(4, Math.ceil(availableParallelism() / 2)) },
  })));

  parentPort.on('message', async (wallet) => {
    try {
      const { encryptedValues, inputProof } = await (await sdk).encrypt({
        values: [{ value: drawLot(), type: 'ebool' }], contractAddress: ADDR.rooms, userAddress: wallet,
      });
      parentPort.postMessage({ ballot: encryptedValues[0], proof: inputProof });
    } catch (error) {
      parentPort.postMessage({ error: error.name }); // its message could repeat what was to be sealed
    }
  });
}
