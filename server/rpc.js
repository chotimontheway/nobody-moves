// Small helpers: errors, the log, and loops.
import { BaseError, ContractFunctionRevertedError } from 'viem';

/** A refusal that the visitor may read as it is: an HTTP code and a plain sentence. */
export class Refused extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** The name of the contract error when a call was refused by a contract, '' when it has no name, null for any other failure. */
export function refusal(error) {
  const revert = error instanceof BaseError && error.walk((cause) => cause instanceof ContractFunctionRevertedError);
  return revert ? (revert.data?.errorName ?? '') : null;
}

/** One short line for the log. viem's full message repeats the whole request. */
export const brief = (error) => `${error.shortMessage ?? error.message}${error.details ? ` (${error.details.slice(0, 120)})` : ''}`;

export const log = (...parts) => console.log(new Date().toISOString(), ...parts);

/**
 * Calls `work` again and again. A failure is logged and the next round still comes.
 * @param {number | (() => number)} seconds the pause between two rounds
 */
export function repeat(name, seconds, work) {
  let timer, stopped = false;
  const round = async () => {
    try { await work(); } catch (error) { log(`${name} failed:`, brief(error)); }
    if (!stopped) timer = setTimeout(round, (typeof seconds === 'function' ? seconds() : seconds) * 1000);
  };
  round();
  return () => { stopped = true; clearTimeout(timer); };
}
