// Turns what contracts, wallets and Zama answer into plain words: what happened, and whether anything moved.
import { amount } from '../../shared/format.js';
import { STATUS } from '../../shared/status.js';

/** A problem that we noticed ourselves, already in words. `kind` lets a page offer the right next step. */
export class Problem extends Error {
  constructor(text, { title = '', kind = '' } = {}) {
    super(text);
    this.title = title;
    this.kind = kind;
  }
}

/** Why the room refuses, by what it is doing by now. */
const TOO_LATE = {
  LastCall: 'The room is full now. Nobody can join any more, but everybody inside can still leave.',
  Deciding: 'The door is shut. Tokens cannot move now, only ballots can be replaced.',
  Counting: 'The ballots are closed and the answer is being opened.',
  Locked: 'The room is locked. Nothing moves before the lock ends.',
  NotFull: 'The gathering has ended without filling the room.',
};

/** A token that refuses in plain text. viem calls every such error "Error". */
const inPlainText = (said) => (/allowance/i.test(said) ? 'Your wallet allowed less than this deposit. Press Stop here, start again and allow the full amount.' : `The contract answered: ${said}.`);

/** Why a contract refused, by the name of its error. Each is a whole sentence. */
const REFUSALS = {
  WrongStatus: (status) => TOO_LATE[STATUS[status]] ?? 'This room is over.',
  BadAmount: 'This amount is below the smallest deposit or above the limit for one wallet.',
  NotInRoom: 'This wallet has nothing in this room.',
  WaitingForCreator: "The room is full and waits for the token's creator. Only the creator can still join.",
  BadTerms: 'The contract does not take this combination of choices for this token.',
  NotStandardToken: 'This test version only takes plain tokens from our own copy of OpenFour. Tokens with a tax or other extras do not work.',
  NotSettled: 'Many wallets have left this room, and some are still to be taken off the count. Try again.',
  SafeERC20FailedOperation: 'The token did not move. Check that you still have this amount.',
  SenderNotAllowedToUseHandle: 'This ballot was sealed for another wallet. Seal it again.',
  NoProof: 'The ballot was not sealed. Seal it again.',
  AlreadyCounting: 'The counting has already started.',
  Error: inPlainText,
  KMSInvalidSigner: 'The signatures under this answer do not fit.',
};

/** The names viem, the wallets and Zama's SDK use when a service did not answer. */
const ZAMA_DOWN = ['RELAYER_REQUEST_FAILED', 'DECRYPTION_FAILED', 'ENCRYPTION_FAILED', 'CONFIGURATION', 'NO_CIPHERTEXT', 'ENCRYPT_OFFLOAD_UNAVAILABLE'];
const CHAIN_DOWN = ['HttpRequestError', 'TimeoutError', 'RpcRequestError'];

/** The error and everything it was caused by, outermost first. */
function* causes(error) {
  for (let e = error, depth = 0; e && depth < 12; e = e.cause, depth++) yield e;
}
const find = (error, test) => { for (const e of causes(error)) if (test(e)) return e; return null; };

export const isRejected = (error) =>
  Boolean(find(error, (e) => e.code === 4001 || e.code === 'SIGNING_REJECTED' || e.name === 'UserRejectedRequestError'));

/**
 * @param {unknown} error
 * @param {{sent?: boolean}} context sent: a transaction of this step, or the one it waits for, is already on its way
 * @returns {{title: string, text: string, kind: string}} plain text
 */
export function explain(error, { sent = false } = {}) {
  const own = find(error, (e) => e instanceof Problem || e.name === 'ApiError');
  if (own) return { title: own.title ?? '', text: own.message, kind: own.kind ?? '' };
  if (isRejected(error)) return { title: 'You cancelled in your wallet.', text: 'Nothing was sent.', kind: 'rejected' };

  const refusal = find(error, (e) => e.data?.errorName)?.data;
  if (refusal) {
    const reason = REFUSALS[refusal.errorName] ?? `The contract answered: ${refusal.errorName}.`;
    return { title: sent ? 'The transaction failed.' : 'Nothing was sent.', text: typeof reason === 'function' ? reason(...refusal.args) : reason, kind: refusal.errorName };
  }
  if (find(error, (e) => e.code === -32002)) {
    return { title: 'Your wallet is already asking you something.', text: 'Open it and finish that request first.', kind: 'busy' };
  }
  if (find(error, (e) => /insufficient funds/i.test(e.details ?? ''))) {
    return { title: 'Not enough test BNB for the fee.', text: 'Nothing was sent. Test BNB is free.', kind: 'gas' };
  }
  if (find(error, (e) => ZAMA_DOWN.includes(e.code))) {
    return { title: "Zama's service is not answering.", text: sent ? 'The ballots are closed and only the answer is late. Try again in a minute.' : 'Your tokens have not moved. Try again in a minute.', kind: 'zama' };
  }
  if (find(error, (e) => e.name === 'WaitForTransactionReceiptTimeoutError')) {
    return { title: 'Your transaction is not in a block yet.', text: 'It was sent. Try again to wait longer, or speed it up in your wallet.', kind: 'chain' };
  }
  if (find(error, (e) => CHAIN_DOWN.includes(e.name))) {
    return {
      title: 'BNB testnet is not answering.',
      text: sent ? 'Your transaction was sent. Try again to see how it ended.' : 'Nothing was sent. Check your connection and try again.',
      kind: 'chain',
    };
  }
  const reason = String(error?.shortMessage ?? error?.message ?? error).split('\n')[0];
  return { title: sent ? 'We do not know yet how this ended.' : 'That did not work.', text: `Your wallet or the network said: ${reason}`, kind: '' };
}

/** "0.00012": native coin, 5 decimals, rounded up for what is needed and down for what is there. */
export const bnb = (wei, { up = false } = {}) => amount(wei / 10n ** 12n, { digits: 5, up });
