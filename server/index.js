// Starts everything: node server/index.js. Settings come from the environment or from .env, see `settings`.
import { join } from 'node:path';
import { privateKeyToAccount } from 'viem/accounts';
import { ADDR, RPC_URL, publicClient } from '../shared/chain.js';
import { createAnswers } from './answers.js';
import { createHealth } from './health.js';
import { historyClients, pastReader } from './history.js';
import { createApi } from './http.js';
import { createIndexer } from './indexer.js';
import { createLimits } from './limits.js';
import { createPractice, noPractice } from './practice.js';
import { createPush, loadVapidKeys } from './push.js';
import { log, repeat } from './rpc.js';
import { createRunner } from './runner.js';
import { createSealer } from './sealer.js';
import { createSplit } from './split.js';
import { fileOf, openStore } from './store.js';
import { createWallet } from './wallet.js';
import { createZama } from './zama.js';

const ROOT = join(import.meta.dirname, '..');
try { process.loadEnvFile(join(ROOT, '.env')); } catch { /* without the file the environment has everything */ }

const env = process.env;
const settings = {
  rpcUrl: env.BSC_TESTNET_RPC || RPC_URL,
  historyUrl: env.BSC_TESTNET_HISTORY_RPC || undefined, // for blocks that the first node has forgotten
  host: env.HOST || '127.0.0.1',
  port: Number(env.PORT || 8860),
  trustProxy: env.TRUST_PROXY === 'on', // only behind our own proxy, which adds X-Forwarded-For
  dataDir: env.DATA_DIR || join(ROOT, 'data'),
  keyFolder: env.FHE_KEY_DIR || join(ROOT, 'web/public/fhe/97'),
  siteUrl: (env.SITE_URL || 'http://127.0.0.1:5191').replace(/\/$/, ''),
  // Without its key, or with RUNNER=off or PRACTICE=off, a job is off.
  runnerKey: env.RUNNER !== 'off' && env.RUNNER_PRIVATE_KEY,
  hostKey: env.PRACTICE !== 'off' && env.HOST_PRIVATE_KEY,
  botKeys: Array.from({ length: 9 }, (_, i) => env[`BOT${i + 1}_PRIVATE_KEY`]).filter(Boolean),
};

const client = publicClient(settings.rpcUrl), history = historyClients(settings.historyUrl);
const store = openStore(join(settings.dataDir, fileOf(ADDR.rooms))); // a new deployment starts with an empty one
const zama = createZama({ client, rpcUrl: settings.rpcUrl });
const limits = createLimits(store);
const push = createPush({ store, limits, siteUrl: settings.siteUrl, vapid: loadVapidKeys(settings.dataDir) });
const indexer = createIndexer({ client, history: history.ours, store });

const walletOf = (key) => createWallet({ account: privateKeyToAccount(key), client });
const runner = settings.runnerKey ? walletOf(settings.runnerKey) : undefined;
const host = settings.hostKey ? walletOf(settings.hostKey) : undefined, bots = host ? settings.botKeys.map(walletOf) : [];
const practice = host && bots.length ? createPractice({ client, store, limits, host, bots, runner, seal: createSealer({ rpcUrl: settings.rpcUrl, keyFolder: settings.keyFolder }) }) : noPractice;

let relayerUp = false;
const health = createHealth({
  store, client, isRelayerUp: () => relayerUp, stock: practice.stock,
  wallets: [...(host ? [{ role: 'host', address: host.address }] : []), ...(runner ? [{ role: 'runner', address: runner.address }] : []), ...bots.map(({ address }) => ({ role: 'bot', address }))],
});

const stops = [
  repeat('reading the chain', () => (indexer.isBusy() ? 2 : 5), indexer.round),
  repeat('reading events again', 5, indexer.repair),
  repeat('reading old blocks', 300, indexer.findAges),
  repeat('sending notices', 5, push.round),
  repeat('forgetting visitors', 600, limits.forget),
  repeat('checking the relayer', 60, async () => { relayerUp = await zama.isUp(); }),
  repeat('checking ourselves', () => (store.head() ? 60 : 5), async () => { if (store.head()) await health.round(); }),
];
if (runner) {
  const { round } = createRunner({ client, store, wallet: runner, reveal: zama.reveal, host: host?.address });
  stops.push(repeat('posting answers', 1, () => { round(); }));
}
if (practice !== noPractice) {
  stops.push(
    repeat('moving the bots', 2, () => { practice.round(); }),
    repeat('sealing ballots ahead', 5, practice.prepare),
    repeat('filling up gas', 60, practice.refuel),
  );
}
log(`runner: ${runner?.address ?? 'off'}, practice host: ${host?.address ?? 'off'} with ${bots.length} bots`);

const { origin, protocol } = new URL(settings.siteUrl);
const server = createApi({
  store, client, past: pastReader(client, history.visitors), answers: createAnswers(store), splitOf: createSplit({ client }), practice, push, health,
  trustProxy: settings.trustProxy,
  origins: protocol === 'https:' ? [origin] : [origin, origin.replace('127.0.0.1', 'localhost')],
});
server.listen(settings.port, settings.host, () => log(`API on http://${settings.host}:${settings.port} for rooms in ${ADDR.rooms}, reading ${new URL(settings.rpcUrl).host}`));

function stop() {
  log('stopping');
  for (const end of stops) end();
  server.close();
  store.close();
  process.exit(0); // Zama's worker threads would keep the process alive
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
