import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createPublicClient, http, keccak256, parseTransaction } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { bscTestnet } from 'viem/chains';
import { createWallet } from './wallet.js';
import { who } from './testing.js';

/** A node that mines at once. `on` gives its answer to a transaction: { error }: refused, { status }: taken, but the answer is lost. Nothing: all is well. */
async function setup(t, on = () => {}) {
  const account = privateKeyToAccount(generatePrivateKey()), mined = [];
  const node = { mined, sends: 0, nonce: 0, reverts: false };
  const methods = {
    eth_getTransactionCount: () => `0x${node.nonce.toString(16)}`,
    eth_blockNumber: () => '0x10',
    eth_getTransactionReceipt: ([hash]) => (mined.includes(hash) ? { transactionHash: hash, blockNumber: '0x1', status: node.reverts ? '0x0' : '0x1', logs: [] } : null),
    eth_sendRawTransaction([raw]) {
      const hash = keccak256(raw), answer = on(++node.sends, node) ?? {};
      if (answer.error) throw Object.assign(new Error(answer.error), { status: 200 });
      if (mined.includes(hash)) throw Object.assign(new Error('already known'), { status: 200 });
      if (parseTransaction(raw).nonce !== node.nonce) throw Object.assign(new Error('nonce too low'), { status: 200 });
      mined.push(hash);
      node.nonce++;
      if (answer.status) throw Object.assign(new Error('gateway'), { status: answer.status });
      return hash;
    },
  };
  const server = createServer(async (req, res) => {
    let text = '';
    for await (const part of req) text += part;
    const { id, method, params } = JSON.parse(text);
    const reply = (status, data) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', id, ...data })); };
    try {
      reply(200, { result: methods[method](params) });
    } catch (error) {
      if (error.status === 200) reply(200, { error: { code: -32000, message: error.message } });
      else { res.writeHead(error.status ?? 500); res.end(); }
    }
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  const client = createPublicClient({ chain: bscTestnet, transport: http(`http://127.0.0.1:${server.address().port}`, { retryCount: 3, retryDelay: 1 }) });
  return { node, wallet: createWallet({ account, client }) };
}

test('the node takes a payment and its answer is lost: it is paid once, and we know it', async (t) => {
  for (const lost of [(n) => n === 1 && { status: 504 }, (n) => (n === 1 ? { status: 504 } : { error: 'nonce too low' })]) {
    const { node, wallet } = await setup(t, (n) => lost(n) || undefined);
    const { transactionHash } = await wallet.pay(who(1), 5n);
    assert.deepEqual(node.mined, [transactionHash]);
  }
});

test('another program used the nonce: the next one is taken', async (t) => {
  const { node, wallet } = await setup(t, (n, it) => { if (n === 1) it.nonce++; });
  await wallet.pay(who(1), 5n);
  assert.deepEqual([node.mined.length, node.sends], [1, 2]);
});

test('a refusal means that nothing was sent, or that nothing was given', async (t) => {
  const poor = await setup(t, () => ({ error: 'insufficient funds' }));
  await assert.rejects(poor.wallet.pay(who(1), 5n), (error) => !error.maybeSent && /insufficient/.test(error.details));
  const reverting = await setup(t);
  reverting.node.reverts = true;
  await assert.rejects(reverting.wallet.pay(who(1), 5n), (error) => !error.maybeSent && /refused on chain/.test(error.message));
});
