// The wallet button and its panel, and what stands between a visitor and a transaction: no wallet, the wrong network,
// no test BNB.
import { CHAIN_ID, CHAIN_NAME } from '../../shared/chain.js';
import { esc } from '../../shared/format.js';
import { GAME_GAS } from '../../shared/rules.js';
import { $, announce } from './ui/dom.js';
import { address, copyButton, notice } from './ui/parts.js';
import { openSheet } from './ui/sheet.js';
import { bnb, explain } from './errors.js';
import { connect, deletePracticeWallet, forget, networkName, onWallet, refreshBalance, restore, switchNetwork, usePracticeWallet, wallet, wallets } from './wallet.js';

const FAUCET = 'https://www.bnbchain.org/en/testnet-faucet';
const MICRO = 10n ** 12n; // wei
/**
 * The wei that each step needs: the gas we measured at 0.1 gwei and a fifth more, as `ask` in wallet.js, which checks the
 * exact number before it sends. `game` is a whole practice: join, one new ballot, take out.
 */
export const FEE = { open: 30n * MICRO, join: 65n * MICRO, ballot: 50n * MICRO, out: 15n * MICRO, answer: 70n * MICRO, game: GAME_GAS };

export const faucetLink = `<a class="btn line small" href="${FAUCET}" target="_blank" rel="noopener">Get test BNB</a>`;

const onButton = () => { $('#wallet-button').textContent = !wallet ? 'Connect wallet' : wallet.practice ? 'Practice wallet' : 'Your wallet'; };
onWallet(onButton);
/** Resolves when the wallet of the last visit is back, or when it is clear that there is none. */
export const ready = restore().finally(onButton);

/**
 * A notice with the one thing to do first, or '' when the visitor is ready. Goes where the main button would be.
 * @param {bigint} need wei for the fees of what comes next
 */
export function gate(need, { title = 'You need a wallet for this.', text = 'Looking around does not need one.' } = {}) {
  if (!wallet) {
    return notice({ title, text, html: '<button type="button" class="btn" data-wallet="choose">Connect a wallet</button><button type="button" class="link" data-wallet="practice">Use a practice wallet</button>' });
  }
  if (wallet.chainId !== CHAIN_ID) {
    return notice({ kind: 'problem', title: `Your wallet is on ${networkName(wallet.chainId)}.`, text: `Nobody Moves runs on ${CHAIN_NAME}.`, html: '<button type="button" class="btn" data-wallet="switch">Switch network</button>' });
  }
  if (wallet.balance !== null && wallet.balance < need) {
    return notice({
      kind: 'problem', title: 'Not enough test BNB.',
      text: `You need about ${bnb(need, { up: true })} test BNB for fees and have ${bnb(wallet.balance)}. Test BNB is free.`,
      html: `<a class="btn small" href="/practice">Get a practice kit</a>${faucetLink}<button type="button" class="link" data-wallet="recheck">Check again</button>`,
    });
  }
  return '';
}

const icon = (source) => (/^data:image\//.test(source) ? `<img src="${esc(source)}" alt="" width="28" height="28">` : '');

const PRACTICE_OFFER = `<p><b>No wallet?</b> A practice wallet is a key made in this browser and kept only here. It is for this testnet and has no real money in it. You can delete it any time.</p>
<div class="actions"><button type="button" class="btn line small" data-wallet="practice">Use a practice wallet</button></div>`;

/** On a phone wallets are apps with their own browser, so the page has to move there. */
const noWallet = () => (matchMedia('(pointer: coarse)').matches
  ? `<p>To use your own wallet on a phone, open this page in the browser inside your wallet app.</p>
<div class="actions"><a class="btn small" href="https://link.metamask.io/dapp/${esc(location.host + location.pathname + location.search)}">Open in MetaMask</a>${copyButton(location.href, 'the link to this page')}</div>`
  : `<p>We found no wallet app in this browser. Install one, then reload this page.</p>
<div class="actions"><a class="btn line small" href="https://metamask.io/download" target="_blank" rel="noopener">Get MetaMask</a></div>`);

function choose() {
  const list = wallets();
  const sheet = openSheet({
    title: 'Connect a wallet',
    html: `${list.length ? `<ul class="wallets">${list.map(({ info }, i) => `<li><button type="button" class="btn line" value="${i}">${icon(info.icon)}${esc(info.name)}</button></li>`).join('')}</ul>` : noWallet()}
<p class="error" role="alert"></p>${PRACTICE_OFFER}
<div><button type="button" class="link" data-close>Close</button></div>`,
  });
  const problem = $('.error', sheet);
  $('.wallets', sheet)?.addEventListener('click', async ({ target }) => {
    const button = target.closest('button');
    if (!button) return;
    problem.textContent = '';
    button.disabled = true;
    try {
      await connect(list[button.value]);
      sheet.close();
      announce('Wallet connected.');
    } catch (error) {
      const { title, text } = explain(error);
      problem.textContent = `${title} ${text}`.trim();
      button.disabled = false;
    }
  });
}

function menu() {
  if (!wallet) { choose(); return; }
  openSheet({
    title: wallet.practice ? 'Your practice wallet' : 'Your wallet',
    html: `<p>${address(wallet.address, 'your address')}</p>
<p class="muted">${esc(wallet.name)}${wallet.balance === null ? '' : `, ${bnb(wallet.balance)} test BNB for fees`}${wallet.practice ? '. Its key is only in this browser. It signs without asking you, and it is for this testnet only: never send real money to it.' : ''}</p>
<div class="actions"><a class="btn small" href="/me">My rooms</a><button type="button" class="btn line small" data-wallet="forget">Disconnect</button>${wallet.practice ? '<button type="button" class="link" data-wallet="delete">Delete it</button>' : ''}</div>
<div><button type="button" class="link" data-close>Close</button></div>`,
  });
}

function askDelete() {
  openSheet({
    title: 'Delete the practice wallet?',
    html: `<p>Its key is nowhere else. Test tokens that it still has, also those in a room, can then never be moved again.</p>
<div class="actions"><button type="button" class="btn small" data-wallet="delete-now">Delete it for good</button><button type="button" class="btn line small" data-close>Keep it</button></div>`,
  });
}

const ACTIONS = {
  menu, choose, forget, switch: switchNetwork, recheck: refreshBalance,
  practice() { usePracticeWallet(); $('#sheet')?.close(); announce('You use a practice wallet now.'); },
  delete: askDelete, 'delete-now': deletePracticeWallet,
};

/** Runs what a `data-wallet` button says. startPage in dom.js calls it for every such button of the page. */
export async function onWalletButton(button) {
  await ready;
  button.disabled = true;
  try {
    await ACTIONS[button.dataset.wallet]();
  } catch (error) {
    const { title, text } = explain(error);
    const line = $('.error', button.parentElement) ?? button.parentElement.appendChild(Object.assign(document.createElement('p'), { className: 'error' }));
    line.textContent = `${title} ${text}`.trim();
  } finally {
    button.disabled = false;
  }
}
