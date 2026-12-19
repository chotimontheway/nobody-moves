// A wallet of the server: one transaction after another, tried for free before it is sent.
import {
  HttpRequestError, TimeoutError, TransactionReceiptNotFoundError, WaitForTransactionReceiptTimeoutError, encodeFunctionData, keccak256, parseGwei,
} from 'viem';

export const GAS_PRICE = parseGwei('0.1'); // mined within about a second
const PAY_GAS = 60_000n; // a receiver that is a contract cannot burn more than this
const WAIT_MS = 45_000;
const NONCE_TAKEN = /nonce too low|replacement transaction underpriced/i; // another program uses this wallet too
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** The request may have arrived all the same. A node that answers with a refusal did not take it. */
const isLost = (error) => error instanceof TimeoutError || (error instanceof HttpRequestError && !(error.status < 500));

/**
 * Both give the receipt. An error with `maybeSent` means that nobody knows: the transaction can still be mined, or it was already.
 * @param {{account: import('viem').PrivateKeyAccount, client: import('viem').PublicClient}} parts
 * @returns {{address: string, send: (call: object) => Promise<object>, pay: (to: string, wei: bigint) => Promise<object>}}
 */
export function createWallet({ account, client }) {
  let queue = Promise.resolve(), stuck = 0;

  /** Gives the node the same signed bytes until it answers. However often they arrive, it is one transaction. */
  async function broadcast(signed) {
    try {
      await client.request({ method: 'eth_sendRawTransaction', params: [signed] }); // viem tries again when there is no answer
    } catch (error) {
      if (!/already known/i.test(error.details ?? '') && !isLost(error)) throw error;
    }
  }

  async function mine(what, call) {
    for (let attempt = 1; ; attempt++) {
      // After a transaction that nobody picked up: take its place and pay more.
      const nonce = await client.getTransactionCount({ address: account.address, blockTag: stuck ? 'latest' : 'pending' });
      const signed = await account.signTransaction({ ...call, nonce, gasPrice: GAS_PRICE * 2n ** BigInt(Math.min(stuck, 4)), chainId: client.chain.id, type: 'legacy' });
      const hash = keccak256(signed);
      try {
        await broadcast(signed);
      } catch (error) {
        if (attempt === 4 || !NONCE_TAKEN.test(error.details ?? '')) throw error;
        await sleep(1_500);
        // The nonce is also taken when our own transaction was mined and only the answer was lost.
        const isOther = await client.getTransactionReceipt({ hash }).then(() => false, (missing) => missing instanceof TransactionReceiptNotFoundError);
        if (isOther) continue;
      }
      let receipt;
      try {
        receipt = await client.waitForTransactionReceipt({ hash, timeout: WAIT_MS, pollingInterval: 1_000 });
      } catch (error) {
        if (error instanceof WaitForTransactionReceiptTimeoutError) stuck++;
        throw Object.assign(error, { maybeSent: true });
      }
      stuck = 0;
      if (receipt.status !== 'success') throw new Error(`${what} was refused on chain: ${hash}`);
      return receipt;
    }
  }

  /** One at a time, so that two parts of the server never use the same nonce. */
  function inLine(work) {
    const done = queue.then(work);
    queue = done.catch(() => {});
    return done;
  }

  return {
    address: account.address,
    send: (call) => inLine(async () => {
      await client.simulateContract({ account, ...call }); // a refusal shows here, for free
      const gas = await client.estimateContractGas({ account, ...call }) * 13n / 10n;
      return mine(call.functionName, { to: call.address, data: encodeFunctionData(call), gas });
    }),
    pay: (to, wei) => inLine(() => mine('a payment', { to, value: wei, gas: PAY_GAS })),
  };
}
