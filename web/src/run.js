// Runs the steps of one wallet action, one line each, with honest progress.
import { announce } from './ui/dom.js';
import { notice, taskList } from './ui/parts.js';
import { explain } from './errors.js';
import { ask, mined, switchNetwork } from './wallet.js';
import { faucetLink } from './gate.js';

/** The visitor stopped after a problem. Nothing is left running. */
export class Stopped extends Error {}

/**
 * @param {HTMLElement} el where the lines go
 * @param {{text: string, work: (tell: (line: {note?: string, tx?: string}) => void) => Promise<void>, sent?: boolean}[]} steps
 *   sent: the step only reads the result of an earlier transaction
 * @returns {Promise<void>} when all steps are done. Rejects with Stopped when the visitor gives up after a problem.
 */
export async function run(el, steps) {
  const lines = steps.map(({ text }) => ({ text, state: 'next' }));
  const paint = (after = '') => { el.innerHTML = taskList(lines) + after; };

  let repair = async () => {};
  for (let i = 0; i < steps.length;) {
    const { text, work, sent } = steps[i];
    lines[i] = { text, state: 'now', tx: lines[i].tx };
    paint();
    announce(text);
    try {
      await repair();
      repair = async () => {};
      await work((more) => { Object.assign(lines[i], more); paint(); if (more.note) announce(more.note); });
      Object.assign(lines[i], { state: 'done', note: '' });
      i++;
    } catch (error) {
      const problem = explain(error, { sent: sent || Boolean(lines[i].tx) });
      Object.assign(lines[i], { state: 'failed', note: '' });
      const choice = await askWhatNext(el, paint, problem);
      if (choice === 'stop') { el.innerHTML = ''; throw new Stopped(); }
      if (problem.kind === 'network') repair = switchNetwork;
    }
  }
  paint();
}

/** Shows a problem with its next step. Resolves to 'again' or 'stop'. */
function askWhatNext(el, paint, { title, text, kind }) {
  paint(`<div class="after">${notice({
    kind: 'problem', title, text,
    html: `<button type="button" class="btn small" data-next="again">${kind === 'network' ? 'Switch network and try again' : 'Try again'}</button>${kind === 'gas' ? faucetLink : ''}<button type="button" class="link" data-next="stop">Stop here</button>`,
  })}</div>`);
  announce(`${title} ${text}`);
  return new Promise((done) => {
    for (const button of el.querySelectorAll('[data-next]')) button.addEventListener('click', () => done(button.dataset.next), { once: true });
  });
}

/**
 * A step that sends one transaction and waits for it. Trying again after the wallet has sent it only waits again.
 * @param {{text: string, call: () => object|Promise<object>, then?: (receipt: object) => void|Promise<void>}} options
 *   call: what to send, see `ask` in wallet.js
 */
export function txStep({ text, call, then = () => {} }) {
  let hash;
  return {
    text,
    async work(tell) {
      if (!hash) {
        tell({ note: 'Waiting for your wallet. Open it and confirm.' });
        hash = await ask(await call());
      }
      tell({ note: 'Sent. Waiting for BNB testnet.', tx: hash });
      let receipt;
      try {
        receipt = await mined(hash);
      } catch (error) {
        if (error.kind === 'reverted') hash = undefined;
        throw error;
      }
      tell({ tx: receipt.transactionHash }); // another one after Speed up in the wallet
      await then(receipt);
    },
  };
}
