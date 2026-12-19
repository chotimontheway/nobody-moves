// Copies Zama's active public key and parameters to our own address, after checking both against Zama's contract.
// node scripts/refresh-fhe-key.mjs [folder]
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { shake256 } from '@noble/hashes/sha3.js';
import { createPublicClient, http, parseAbi, toHex } from 'viem';
import { sepolia } from 'viem/chains';
import { ROOT } from './lib.mjs';

const folder = process.argv[2] ?? join(ROOT, 'web/public/fhe/97');
const KEYS = '0x77389113d7000EcBCfc2bDed57202f5f46109934'; // Zama keeps the keys of all its test chains in this contract on Sepolia
const ABI = parseAbi([
  'struct Digest { uint8 keyType; bytes digest; }',
  'function getActiveKeyId() view returns (uint256)',
  'function getActiveCrsId() view returns (uint256)',
  'function getKeyMaterials(uint256 id) view returns (string[] urls, Digest[] digests)',
  'function getCrsMaterials(uint256 id) view returns (string[] urls, bytes digest)',
]);
const PUBLIC_KEY = 1; // keyType

const client = createPublicClient({ chain: sepolia, transport: http('https://ethereum-sepolia-rpc.publicnode.com') });
const read = (functionName, ...args) => client.readContract({ address: KEYS, abi: ABI, functionName, args });

/** Downloads a file in parts, because one connection to this storage can be very slow. */
async function download(url, parts) {
  const size = Number((await fetch(url, { method: 'HEAD' })).headers.get('content-length')), step = Math.ceil(size / parts);
  const file = new Uint8Array(size);
  const part = async (from, tries = 5) => {
    try {
      const answer = await fetch(url, { headers: { range: `bytes=${from}-${Math.min(size, from + step) - 1}` } });
      if (answer.status !== 206) throw new Error(`status ${answer.status}`);
      const bytes = new Uint8Array(await answer.arrayBuffer());
      if (bytes.length !== Math.min(step, size - from)) throw new Error('a part came back too short');
      file.set(bytes, from);
    } catch (error) {
      if (tries === 1) throw error;
      await part(from, tries - 1);
    }
  };
  await Promise.all(Array.from({ length: Math.ceil(size / step) }, (_, i) => part(i * step)));
  return file;
}

function check(name, domain, bytes, expected) {
  const found = toHex(shake256.create({ dkLen: 32 }).update(new TextEncoder().encode(domain)).update(bytes).digest());
  if (found !== expected.toLowerCase()) throw new Error(`${name}: the contract says ${expected}, the file has ${found}`);
}

const { response } = await (await fetch('https://relayer.testnet.zama.org/v2/keyurl')).json();
const [keyNumber, crsNumber] = await Promise.all([read('getActiveKeyId'), read('getActiveCrsId')]);
const [[, keyDigests], [, crsDigest]] = await Promise.all([read('getKeyMaterials', keyNumber), read('getCrsMaterials', crsNumber)]);
const [key, crs] = await Promise.all([
  download(response.fheKeyInfo[0].fhePublicKey.urls[0], 1),
  download(response.crs['2048'].urls[0], 24),
]);
check('public key', 'PDAT_KEY', key, keyDigests.find(({ keyType }) => keyType === PUBLIC_KEY).digest);
check('parameters', 'PDAT_CRS', crs, crsDigest);

const keyId = toHex(keyNumber, { size: 32 }), crsId = toHex(crsNumber, { size: 32 });
await mkdir(folder, { recursive: true });
await writeFile(join(folder, `${keyId}.pk.bin`), key);
await writeFile(join(folder, `${crsId}.crs.bin`), crs);
await writeFile(join(folder, 'meta.json'), JSON.stringify({ keyId, crsId }));
console.log(`Saved the key ${keyId} and the parameters ${crsId} in ${folder}`);
