// Deploys the room contract on BSC testnet and gives our own wallets what they need. Run it again at any time: it only does what is missing.
//   node scripts/01-deploy.mjs            first deployment, later only gas and tokens
//   node scripts/01-deploy.mjs --fresh    a new room contract instead of the one in deployments/97.json
// The token comes from our own copy of OpenFour, because only the official signer can create one in the official set.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { formatEther, parseEther, parseUnits } from 'viem';
import { ABI } from '../shared/chain.js';
import { ROOT, account, book, deploy, mined, pub, read, save, send, wallet } from './lib.mjs';
import { buyOnCurve, createToken } from './openfour.mjs';

const BOTS = Array.from({ length: 9 }, (_, i) => `BOT${i + 1}`);
const w = wallet('DEPLOYER'), me = w.account.address;
const tokens = (n) => parseUnits(String(n), 18);
// What each wallet should hold. A practice room takes at most 15,000 tokens from one wallet.
const GAS = { HOST: '0.004', RUNNER: '0.002', PLAYER: '0.001', ...Object.fromEntries(BOTS.map((bot) => [bot, '0.0008'])) };
const STOCK = { HOST: tokens(5_000_000), PLAYER: tokens(100_000), ...Object.fromEntries(BOTS.map((bot) => [bot, tokens(100_000)])) };

if (!book().token.address) save({ ...book(), token: await createToken(w, w, { name: 'Huddle', symbol: 'HUDL' }) });
// The reader of OpenFour tokens is the one that Still Holding deployed. It has no owner and no state.
if (!book().market.address) save({ ...book(), market: { address: '0xd0FC6d053fD4b0680dCcf7520598B320c9224EF9', reusedFrom: 'Still Holding' } });
if (process.argv.includes('--fresh') || !book().rooms.address) {
  execFileSync('forge', ['build'], { cwd: join(ROOT, 'contracts'), stdio: 'ignore' }); // never an old build
  save({ ...book(), rooms: await deploy(w, 'Rooms', [book().market.address]) });
}
save({ ...book(), ours: { deployer: me, host: account('HOST').address, runner: account('RUNNER').address, player: account('PLAYER').address, bots: BOTS.map((bot) => account(bot).address) } });

const { token, market } = book();
const short = [];
for (const [name, enough] of Object.entries(STOCK)) {
  const to = account(name).address, held = await read(token.address, ABI.erc20, 'balanceOf', [to]);
  if (held < enough / 2n) short.push([to, enough - held]);
}
const need = short.reduce((sum, [, amount]) => sum + amount, 0n), held = await read(token.address, ABI.erc20, 'balanceOf', [me]);
if (need > held) await buyOnCurve(w, market.address, token.address, need - held);
for (const [to, amount] of short) await send(w, token.address, ABI.erc20, 'transfer', [to, amount]);

for (const [name, enough] of Object.entries(GAS)) {
  const to = account(name).address, missing = parseEther(enough) - await pub.getBalance({ address: to });
  if (missing > parseEther(enough) / 2n) await mined(await w.sendTransaction({ to, value: missing, gasPrice: 100_000_000n }), `gas for ${name}`);
}
console.log(book(), 'DEPLOYER has', formatEther(await pub.getBalance({ address: me })), 'tBNB left');
process.exit(0);
