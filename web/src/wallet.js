// The visitor's wallet: a wallet app that announced itself (EIP-6963), or a practice wallet made in this browser. Both
// look the same to the rest of the site. Plus the network, and sending one transaction at a time.
import { createWalletClient, custom, getAddress, http } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { bscTestnet } from 'viem/chains';
import { CHAIN_ID, CHAIN_NAME, RPC_URL, publicClient } from '../../shared/chain.js';
import { Problem, bnb, isRejected } from './errors.js';

export const chain = publicClient();

/** Every wallet that announced itself: { info: {rdns, name, icon}, provider }. */
const found = new Map();
addEventListener('eip6963:announceProvider', ({ detail }) => { if (detail?.info?.rdns) found.set(detail.info.rdns, detail); });
dispatchEvent(new Event('eip6963:requestProvider'));

/** The wallets to choose from. Browsers inside a wallet app may only have the old `window.ethereum`. */
export function wallets() {
  dispatchEvent(new Event('eip6963:requestProvider'));
  if (!found.size && window.ethereum) return [{ info: { rdns: 'injected', name: 'The wallet of this browser', icon: '' }, provider: window.ethereum }];
  return [...found.values()];
}

/**
 * The connected wallet, or null.
 * @type {null | {name: string, practice: boolean, provider: object|null, address: `0x${string}`, chainId: number, balance: bigint|null, client: object}}
 */
export let wallet = null;

const LAST = 'nm-wallet'; // which wallet app was used, so that a reload finds it again
const listeners = new Set();
/** Calls `fn` on every change of wallet, network or BNB balance. Returns a function that stops it. */
export function onWallet(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
const changed = () => { for (const fn of listeners) fn(wallet); };

let unsubscribe = () => {};

// ---- the practice wallet: a key that only this browser has, for this testnet. It signs without asking ----

const KEY = 'nm-practice-key', PRACTICE = 'practice';
export const hasPracticeWallet = () => Boolean(localStorage.getItem(KEY));

/** Uses the practice wallet, and makes one when there is none. */
export function usePracticeWallet() {
  if (wallet?.practice) return;
  const isOther = Boolean(wallet);
  if (!hasPracticeWallet()) localStorage.setItem(KEY, generatePrivateKey());
  localStorage.setItem(LAST, PRACTICE);
  if (isOther) { location.reload(); return; }
  const key = localStorage.getItem(KEY), account = privateKeyToAccount(key);
  // Deleted in another tab: without the stored key nobody could take out what this tab still brings in.
  addEventListener('storage', () => { if (localStorage.getItem(KEY) !== key) location.reload(); });
  wallet = {
    name: 'Practice wallet', practice: true, provider: null, address: account.address, chainId: CHAIN_ID, balance: null,
    client: createWalletClient({ account, chain: bscTestnet, transport: http(RPC_URL, { retryCount: 3, timeout: 10_000 }) }),
  };
  changed();
  refreshBalance();
}

/** Whatever it still has is gone for good. */
export function deletePracticeWallet() {
  localStorage.removeItem(KEY);
  if (localStorage.getItem(LAST) === PRACTICE) localStorage.removeItem(LAST);
  location.reload();
}

// ---- a wallet app ----

function use({ info, provider }, account, chainId) {
  const before = wallet?.address, address = getAddress(account);
  unsubscribe();
  wallet = { name: info.name, practice: false, provider, address, chainId: Number(chainId), balance: null, client: createWalletClient({ account: address, chain: bscTestnet, transport: custom(provider) }) };
  localStorage.setItem(LAST, info.rdns);
  if (before && before !== address) location.reload();

  // Another account has other amounts and other rooms, and no account has none. So the page starts again.
  const onAccounts = ([next]) => { if (!next) forget(); else if (getAddress(next) !== address) location.reload(); };
  const onChain = (id) => { wallet = { ...wallet, chainId: Number(id) }; changed(); };
  provider.on?.('accountsChanged', onAccounts);
  provider.on?.('chainChanged', onChain);
  unsubscribe = () => {
    provider.removeListener?.('accountsChanged', onAccounts);
    provider.removeListener?.('chainChanged', onChain);
  };
  changed();
  refreshBalance();
}

/** Asks the wallet for an account. Call it from a click. */
export async function connect(entry) {
  const [account] = await entry.provider.request({ method: 'eth_requestAccounts' });
  if (!account) throw new Problem('Your wallet did not share an account. Unlock it and try again.');
  use(entry, account, await entry.provider.request({ method: 'eth_chainId' }));
}

const PATIENCE_MS = 3_000;
/** After a reload: the same wallet again, without asking. Resolves to the wallet, or to null when it does not answer. */
export async function restore() {
  const last = localStorage.getItem(LAST);
  if (!last || wallet) return wallet;
  if (last === PRACTICE) { if (hasPracticeWallet()) usePracticeWallet(); return wallet; }
  for (let i = 0; i < 10 && !found.has(last) && last !== 'injected'; i++) await new Promise((done) => setTimeout(done, 50));
  const entry = wallets().find(({ info }) => info.rdns === last);
  if (!entry) return null;
  try {
    const [[account], chainId] = await Promise.race([
      Promise.all(['eth_accounts', 'eth_chainId'].map((method) => entry.provider.request({ method }))),
      new Promise((_, fail) => setTimeout(fail, PATIENCE_MS)),
    ]);
    if (account) use(entry, account, chainId);
  } catch { /* the visitor can choose a wallet again */ }
  return wallet;
}

/** Forgets which wallet was used. A practice wallet stays in this browser until it is deleted. */
export function forget() {
  localStorage.removeItem(LAST);
  location.reload();
}

export async function refreshBalance() {
  const { address } = wallet;
  const balance = await chain.getBalance({ address }).catch(() => null);
  if (wallet?.address !== address) return;
  wallet = { ...wallet, balance };
  changed();
}

const NAMES = { 1: 'Ethereum', 10: 'OP Mainnet', 56: 'BNB Smart Chain', 137: 'Polygon', 8453: 'Base', 42161: 'Arbitrum One', 11155111: 'Sepolia' };
export const networkName = (id) => NAMES[id] ?? `network ${id}`;

/** Moves the wallet to BNB testnet, and adds the network when the wallet does not know it. */
export async function switchNetwork() {
  const { client, provider } = wallet;
  try {
    await client.switchChain({ id: CHAIN_ID });
  } catch (error) {
    if (isRejected(error) || error.code === -32002) throw error;
    await client.addChain({ chain: bscTestnet });
  }
  const chainId = Number(await provider.request({ method: 'eth_chainId' })); // some wallets add a network without switching
  wallet = { ...wallet, chainId };
  changed();
  requireNetwork();
}

function requireNetwork() {
  if (wallet.chainId !== CHAIN_ID) {
    throw new Problem(`Nobody Moves runs on ${CHAIN_NAME}.`, { title: `Your wallet is on ${networkName(wallet.chainId)}.`, kind: 'network' });
  }
}

const LEAST_GAS_PRICE = 100_000_000n; // 0.1 gwei. The testnet node sometimes suggests less, even 0, and then no block takes it.

/**
 * Tries the transaction first, so a refusal costs nothing and has a name. Then asks the wallet.
 * @param {{address: string, abi: object[], functionName: string, args?: unknown[], value?: bigint}} call
 * @returns {Promise<`0x${string}`>} the hash, as soon as the wallet has sent it
 */
export async function ask(call) {
  requireNetwork();
  const { address: account, client } = wallet;
  const [estimate, suggested, balance] = await Promise.all([
    chain.estimateContractGas({ ...call, account }), chain.getGasPrice(), chain.getBalance({ address: account }),
  ]);
  const gasPrice = suggested > LEAST_GAS_PRICE ? suggested : LEAST_GAS_PRICE;
  const gas = (estimate * 12n) / 10n, need = gas * gasPrice + (call.value ?? 0n);
  if (balance < need) {
    throw new Problem(`You need about ${bnb(need, { up: true })} test BNB for this and have ${bnb(balance)}. Nothing was sent.`, { title: 'Not enough test BNB.', kind: 'gas' });
  }
  return client.writeContract({ ...call, gas, gasPrice });
}

/** Waits until a transaction is in a block. Throws when it failed there. */
export async function mined(hash) {
  let reason = ''; // why another transaction took its place, for example after Speed up or Cancel in the wallet
  const receipt = await chain.waitForTransactionReceipt({ hash, timeout: 120_000, pollingInterval: 1_500, onReplaced: (by) => { ({ reason } = by); } });
  if (wallet) refreshBalance();
  if (reason === 'cancelled' || reason === 'replaced') {
    throw new Problem('Another transaction took its place, so this step did not happen.', { title: 'It was cancelled in your wallet.', kind: 'reverted' });
  }
  if (receipt.status !== 'success') {
    throw new Problem('It was sent but the contract refused it. Your tokens have not moved.', { title: 'The transaction failed.', kind: 'reverted' });
  }
  return receipt;
}
