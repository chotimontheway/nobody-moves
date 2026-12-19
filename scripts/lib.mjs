// Shared helpers for every script: keys from .env, one chain, readable receipts.
import fs from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPublicClient, createWalletClient, getAddress, http, parseEventLogs, nonceManager } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { bscTestnet } from 'viem/chains';
import { ZamaSDK, MemoryStorage } from '@zama-fhe/sdk';
import { createConfig } from '@zama-fhe/sdk/viem';
import { node } from '@zama-fhe/sdk/node';
import { bscTestnet as bscFhe } from '@zama-fhe/sdk/chains';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
try { process.loadEnvFile(join(ROOT, '.env')); } catch { /* keys may come from the environment */ }
const RPC = process.env.BSC_TESTNET_RPC || 'https://bsc-testnet-rpc.publicnode.com';
const GAS_PRICE = 100_000_000n; // 0.1 gwei, what the node suggests
export const pub = createPublicClient({ chain: bscTestnet, transport: http(RPC, { retryCount: 5, retryDelay: 800 }) });

export const account = (name) => {
  const key = process.env[`${name}_PRIVATE_KEY`];
  if (!key) throw new Error(`${name}_PRIVATE_KEY is missing from .env`);
  return privateKeyToAccount(key, { nonceManager });
};
export const wallet = (name) => createWalletClient({ account: account(name), chain: bscTestnet, transport: http(RPC, { retryCount: 5, retryDelay: 800 }) });

export const artifact = (name) => {
  const j = JSON.parse(fs.readFileSync(join(ROOT, `contracts/out/${name}.sol/${name}.json`), 'utf8'));
  return { abi: j.abi, bytecode: j.bytecode.object };
};
const FILE = join(ROOT, 'deployments/97.json');
export const book = () => (fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : { chainId: 97 });
export const save = (next) => fs.writeFileSync(FILE, `${JSON.stringify(next, null, 2)}\n`);

export async function mined(hash, label) {
  const r = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
  if (r.status !== 'success') throw new Error(`${label} reverted: ${hash}`);
  console.log(`  ${label}  gas ${r.gasUsed}  ${hash}`);
  return r;
}
/** Two programs sharing a wallet can pick the same nonce. The refused one never entered the chain, so it is safe to send again. */
async function patiently(submit) {
  for (let i = 0; ; i++) {
    try { return await submit(); }
    catch (e) { if (i >= 4 || !/replacement transaction underpriced|nonce too low/i.test(e.details ?? '')) throw e; await sleep(3000); }
  }
}
/** Simulate first so a revert shows its name, then send. */
export async function send(w, address, abi, functionName, args = [], value) {
  const { request } = await pub.simulateContract({ account: w.account, address, abi, functionName, args, value });
  return mined(await patiently(() => w.writeContract({ ...request, gasPrice: GAS_PRICE, gas: undefined })), functionName);
}
export async function deploy(w, name, args = []) {
  const { abi, bytecode } = artifact(name);
  const r = await mined(await patiently(() => w.deployContract({ abi, bytecode, args, gasPrice: GAS_PRICE })), `deploy ${name}`);
  return { address: getAddress(r.contractAddress), block: Number(r.blockNumber), args: args.map(String), tx: r.transactionHash };
}
export const read = (address, abi, functionName, args = []) => pub.readContract({ address, abi, functionName, args });
export const logsOf = (abi, r, eventName) => parseEventLogs({ abi, logs: r.logs, eventName });

const chain = { ...bscFhe, network: RPC };
async function keyBytes() {
  const dir = join(ROOT, 'web/public/fhe/97');
  const { keyId, crsId } = JSON.parse(await readFile(`${dir}/meta.json`, 'utf8'));
  const [pk, crs] = await Promise.all([readFile(`${dir}/${keyId}.pk.bin`), readFile(`${dir}/${crsId}.crs.bin`)]);
  return {
    publicKeyBytes: { id: keyId, bytes: new Uint8Array(pk) },
    crsBytes: { id: crsId, capacity: 2048, bytes: new Uint8Array(crs) },
    metadata: { relayerUrl: chain.relayerUrl, chainId: chain.id },
  };
}
export async function zama(name) {
  const w = wallet(name);
  const sdk = new ZamaSDK(createConfig({
    chains: [chain], publicClient: pub, walletClient: w, storage: new MemoryStorage(),
    relayers: { [chain.id]: node({ timeout: 180_000, fheEncryptionKey: await keyBytes() }) },
    runtime: { numberOfThreads: 8 },
  }));
  return {
    sdk, w,
    /** A sealed ballot for this room contract: true is lock, false is no. */
    async ballot(contractAddress, lock) {
      const { encryptedValues, inputProof } = await sdk.encrypt({ values: [{ value: lock, type: 'ebool' }], contractAddress, userAddress: w.account.address });
      return [encryptedValues[0], inputProof];
    },
    /** Only to show that it is refused: nobody may read a ballot. */
    decrypt: (contractAddress, handle) => sdk.decryption.decryptValues([{ encryptedValue: handle, contractAddress }]),
    async reveal(handle) {
      const r = await sdk.decryption.decryptPublicValues([handle]);
      return { value: r.clearValues[handle], proof: r.decryptionProof, cleartexts: r.abiEncodedClearValues };
    },
  };
}

export const USDC = '0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC';
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const assert = (ok, text) => { if (!ok) throw new Error(`FAILED: ${text}`); console.log(`  ok: ${text}`); };
