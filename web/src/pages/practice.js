import { $, announce, focusOn, put, startPage } from '../ui/dom.js';
import { api } from '../ui/api.js';
import { address, notice } from '../ui/parts.js';
import { mountPlan } from '../room-plan.js';
import { tokens } from '../words.js';
import { esc } from '../../../shared/format.js';

startPage();
addEventListener('pageshow', (event) => { if (event.persisted) location.reload(); }); // Back from the room: start again

// ---- the picture: nine bots and one free place ----

const BOTS = [0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1].map((share, i) => ({ key: `bot-${i}`, share, turns: 1, kind: '', bot: true, label: '' }));
mountPlan($('#plan'), { status: 'Gathering', fill: 0.9, people: BOTS, more: 0, moreShare: 0, chair: 0, sign: { label: 'One place is free', time: '' }, full: '90%' },
  { label: 'A room from above with nine bots in it and one free place.' });

// ---- the way in: a wallet, the kit, the room ----

const start = $('#start');
put(start, '<p class="muted">One moment</p>');
const [{ gate, ready }, walletModule, { Problem, explain }, { run, Stopped }] = await Promise.all([import('../gate.js'), import('../wallet.js'), import('../errors.js'), import('../run.js')]);

const offer = await api.practice().catch((error) => ({ error }));
let busy = false;

function paint() {
  if (busy) return;
  const hadFocus = start.contains(document.activeElement);
  draw();
  if (hadFocus && !start.contains(document.activeElement)) focusOn(start.querySelector('p')); // the button that was pressed is gone
}

function draw() {
  const { wallet } = walletModule, network = wallet && gate(0n); // what a wallet on another network has to do first
  if (offer.error) {
    put(start, notice({ kind: 'problem', title: 'Practice is not possible right now.', text: offer.error.message, html: '<button type="button" class="btn small" data-go="reload">Try again</button>' }));
    return;
  }
  if (offer.roomId === null && !offer.roomsLeft) {
    put(start, notice({ title: 'No more practice rooms today.', text: 'Our bots have played all the rooms of today. Come back tomorrow.', html: '<a class="btn small" href="/rooms">See real rooms</a>' }));
    return;
  }
  const dry = offer.kitsLeft ? '' : '<p><b>The test tokens of today are all given out.</b> You can only start with what your wallet has from before. Or come back tomorrow.</p>';
  if (!wallet) {
    put(start, `${dry}<div class="actions"><button type="button" class="btn" data-go="practice">Use a practice wallet</button><button type="button" class="btn line" data-wallet="choose">Use my own wallet</button></div>
<p class="muted">A practice wallet is a key made in this browser and kept only here. It signs without asking, it is for this testnet only, and you can delete it any time. Never send real money to it.</p>`);
    return;
  }
  put(start, `${dry}<p>${wallet.practice ? 'Your practice wallet' : 'Your wallet'}:<br>${address(wallet.address, 'your address')}</p>
${network}<div class="actions">${network ? '' : '<button type="button" class="btn" data-go="start">Start</button>'}${wallet.practice ? '' : '<button type="button" class="link" data-go="practice">Use a practice wallet instead</button>'}</div>
${dry ? '' : `<p class="muted">We send you ${esc(tokens(offer.kit.units))} test tokens and a little test BNB for the fees. They have no value.</p>`}`);
}

/** The practice room that still has the tokens this wallet needs, or undefined. */
async function roomWithKit(address, mayJoin) {
  try {
    if (await mayJoin(address)) return undefined;
    const { rooms } = await api.wallet(address);
    return rooms.find(({ room, left }) => room.practice && left === null)?.room;
  } catch { return undefined; } // the steps will say what is wrong
}

async function go() {
  busy = true;
  const { wallet, refreshBalance } = walletModule;
  start.shown = null;
  start.innerHTML = '<div><p class="muted">One moment</p></div>';
  focusOn(start.firstElementChild);
  const { mayJoin } = await import('../room/kit.js'), old = await roomWithKit(wallet.address, mayJoin);
  if (old) {
    put(start, notice({ title: `Your test tokens are still in room ${old.id}.`, text: 'Go there and play on. When you have taken them out, you can start again.', html: `<a class="btn small" href="/r/${esc(old.id)}">Go to room ${esc(old.id)}</a>` }));
    focusOn(start.querySelector('p'));
    busy = false;
    return;
  }
  let roomId;
  try {
    await run(start.firstElementChild, [
      { text: 'Get test tokens and a little test BNB', async work(tell) {
        if (await mayJoin(wallet.address)) return; // from the last time
        tell({ note: 'We send them to your wallet. This takes a few seconds.' });
        const { tx } = await api.practiceKit(wallet.address);
        tell({ note: 'Sent. Waiting until your wallet has them.', tx });
        for (let i = 0; !(await mayJoin(wallet.address)); i++) {
          if (i > 45) throw new Problem('The kit was sent but is not in your wallet yet. Try again in a minute.', { title: 'This takes longer than usual.' });
          await new Promise((done) => setTimeout(done, 1000));
        }
        refreshBalance();
      } },
      { text: 'Open the door of a practice room', async work() { ({ roomId } = await api.practiceRoom()); } },
    ]);
  } catch (error) {
    if (!(error instanceof Stopped)) { const { title, text } = explain(error); put(start, notice({ kind: 'problem', title, text })); }
    busy = false;
    paint();
    return;
  }
  announce('The room is ready.');
  location.href = `/r/${roomId}`;
}

start.addEventListener('click', ({ target }) => {
  const what = target.closest('[data-go]')?.dataset.go;
  if (what === 'practice') { walletModule.usePracticeWallet(); announce('Your practice wallet is ready. Press Start.'); }
  if (what === 'start') go();
  if (what === 'reload') location.reload();
});
walletModule.onWallet(paint);
await ready;
paint();
