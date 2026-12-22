// The one thing this visitor can do in the room now: join, change the ballot, leave, take out.
import { ABI, ADDR, CHAIN_ID } from '../../../shared/chain.js';
import { amount, esc, parseAmount, words } from '../../../shared/format.js';
import { UNIT_WEI } from '../../../shared/rules.js';
import { canLeave, canVote, isOver, unlockAt } from '../../../shared/status.js';
import { announce, bringIntoView, chainNow, focusOn, localTimes, put } from '../ui/dom.js';
import { api } from '../ui/api.js';
import { address, notice, timeHere } from '../ui/parts.js';
import { FEE, faucetLink, gate, ready } from '../gate.js';
import { Problem, explain } from '../errors.js';
import { Stopped, run, txStep } from '../run.js';
import { onWallet, refreshBalance, wallet } from '../wallet.js';
import { belowFull, canJoin, dates, tokens } from '../words.js';
import { checkTerms, readMine, readRoom, unsettled } from './onchain.js';

const zama = () => import('../zama.js');
const contract = { address: ADDR.rooms, abi: ABI.rooms };
const SEALED = 'Your ballot is sealed. Nobody can read it, not even you. Send a new one to change it.';

/**
 * Two equal choices, none of them set, in a random order, so that nothing on the page leans to one side.
 * Both are said in a sentence of the same kind.
 */
function ballotChoices(room) {
  const both = [
    { value: 'lock', name: 'Lock', text: `Everybody's tokens stay here for ${words(room.lock)}.` },
    { value: 'no', name: 'No', text: "Everybody's tokens go back to their owners." },
  ];
  if (Math.random() < 0.5) both.reverse();
  return `<fieldset class="ballot"><legend class="ask-title">Your ballot</legend><div class="two">${both.map((c) => `<label><input type="radio" name="ballot" value="${c.value}" autocomplete="off"><b>${c.name}</b><span>${c.text}</span></label>`).join('')}</div>
<p class="muted">It is sealed on this device before it is sent. The two are shown in random order.</p></fieldset><p class="error" data-ballot-error role="alert"></p>`;
}

const dateList = (room) => `<dl class="dates num">${dates(room, chainNow()).map(({ what, rule, at, note }) => `<div><dt>${what}</dt><dd>${rule ?? timeHere(at)}<small>${rule ? `At the latest ${timeHere(at)}. ` : ''}${note}</small></dd></div>`).join('')}</dl>
<p><b>A no does not protect you.</b> If two thirds of the tokens say lock, you are locked too. Only leaving in time keeps you out.</p>`;

/** Our server normally does this. But it does not have to be ours. */
const SELF_ANSWER = `<details><summary>It takes too long?</summary><div class="stack"><p>Anybody can ask Zama for the answer and post it together with Zama's signatures. It does not have to be our server.</p>
<div><button type="button" class="btn line small" data-open="answer">Open the answer myself</button></div></div></details>`;
const AT_ONCE = 20n; // Rooms.SETTLE_AT_ONCE: so many wallets that left can be taken off the count in one transaction

/**
 * @param {HTMLElement} el
 * @param {{get: () => {room: object, status: string}, moved: (done: (data: object) => boolean) => void}} page
 *   `moved` is called after a transaction. The page then looks often until `done` says that its data has caught up
 */
export function mountAction(el, page) {
  let mine = null; // { units, balance, allowance } of this wallet, from the chain
  let form = null; // 'ballot' | 'more' | 'leave' | 'answer', opened by a button
  let busy = false, shown = '', turn = 0, problem = '';
  let kit = null; // 'coming', or why it did not come

  async function read() {
    const { room } = page.get(), own = ++turn;
    if (!wallet) { mine = null; paint(); return; }
    try {
      const next = await readMine(room, wallet.address);
      if (own !== turn) return;
      mine = next;
      problem = '';
    } catch (error) {
      if (own !== turn) return;
      const { title, text } = explain(error);
      problem = `${title} ${text}`;
    }
    paint();
  }

  // ---- what to show ----

  const left = (room) => BigInt(room.cap) - mine.units;
  /** The contract takes less than the smallest deposit when it is exactly what is left up to the limit. */
  const smallest = (room) => (left(room) < BigInt(room.least) ? left(room) : BigInt(room.least));
  const canBring = (room, status) => canJoin(room, status, wallet.address) && left(room) > 0n;

  function view() {
    const { room, status } = page.get();
    if (form === 'answer' && status === 'Counting') return form;
    if (wallet && !mine) return problem ? 'problem' : 'reading';
    if (wallet && mine.units > 0n) {
      const isOpen = { ballot: canVote(status), leave: canLeave(status), more: canBring(room, status) }[form];
      return isOpen ? form : isOver(status) ? 'out' : 'inside';
    }
    if (status === 'Counting') return 'counting';
    if (status !== 'Gathering') return 'closed';
    return canJoin(room, status, wallet?.address) ? 'join' : 'waiting';
  }

  /** Draws again only when the choices changed, so that looking at the room again never empties a form. */
  function paint() {
    if (busy) return;
    const { room, status } = page.get(), which = view();
    const need = { join: FEE.join, more: FEE.join, ballot: FEE.ballot, leave: FEE.out, out: FEE.out, answer: FEE.answer }[which];
    const before = !need ? '' : gate(need, which === 'answer' ? { title: 'Posting the answer needs a wallet.', text: 'It costs a small fee in test BNB.' } : { title: 'Joining needs a wallet.' });
    const isPoor = which === 'join' && mine && mine.balance < smallest(room);
    const key = [which, status, wallet?.address, before, mine?.units, isPoor, which === 'problem' && problem, (before || isPoor) && kit].join('|');
    if (key !== shown) {
      const hadFocus = el.contains(document.activeElement);
      shown = key;
      el.innerHTML = VIEWS[which](room, status, before);
      localTimes(el);
      wire();
      if (hadFocus) focusOn(el.querySelector('[data-head]'));
    }
    const hint = el.querySelector('[data-hint]');
    if (!hint) return;
    const missing = BigInt(room.full) - BigInt(room.total), seat = wallet.address === room.token.creator ? BigInt(room.seat) - mine.units : 0n;
    const range = smallest(room) === left(room) ? `Exactly ${amount(left(room))}` : `At least ${tokens(room.least, { up: true })}, at most ${amount(left(room), { digits: 2 })}`;
    put(hint, `${range}. You have ${amount(mine.balance, { digits: 2 })}.${missing > 0n ? ` The room still needs ${tokens(missing, { up: true })}.` : ''}${seat > 0n ? ` Your seat needs ${tokens(seat, { up: true })}.` : ''}`);
  }

  const amountField = (room) => `<div class="field"><label for="units">How many $${esc(room.token.symbol)}</label>
<div class="box"><input id="units" name="units" inputmode="decimal" autocomplete="off" aria-describedby="units-hint units-error"><button type="button" class="link" data-max>Max</button></div>
<p class="muted num" id="units-hint" data-hint></p><p class="error" id="units-error" role="alert"></p></div>`;

  const have = (room) => `${esc(amount(mine.units, { digits: 2 }))} $${esc(room.token.symbol)}`;
  const back = '<button type="button" class="link" data-open="">Back</button>';

  const VIEWS = {
    reading: () => '<p class="muted">Reading your wallet</p>',
    problem: () => notice({ kind: 'problem', text: problem, html: '<button type="button" class="btn small" data-reread>Try again</button>' }),
    join(room, status, before) {
      if (!wallet) return `<div class="stack">${before}${dateList(room)}</div>`;
      const { token, practice } = room, isPoor = mine.balance < smallest(room);
      if (practice && wallet.chainId === CHAIN_ID && (before || isPoor)) {
        return notice({ title: 'You need the practice kit first.', text: 'Test tokens, and a little test BNB for the fees. It is free and has no value.', html: `${kit === 'coming' ? '<button type="button" class="btn" disabled>Sending it to your wallet</button>' : '<button type="button" class="btn" data-kit>Get the practice kit</button>'}${before ? faucetLink : ''}<p class="error" role="alert">${kit === 'coming' ? '' : esc(kit ?? '')}</p>` });
      }
      if (before) return before;
      if (isPoor) {
        return notice({ title: `This wallet has ${mine.balance ? `only ${amount(mine.balance, { digits: 2 })}` : 'no'} $${token.symbol}.`, text: `The smallest deposit in this room is ${tokens(smallest(room), { up: true })}.`, html: '<a class="btn small" href="/practice">Try a practice room</a>' });
      }
      return `<form novalidate class="stack" data-kind="join"><h3 data-head>Join this room</h3>${amountField(room)}${ballotChoices(room)}${dateList(room)}
<button type="submit" class="btn">Seal the ballot and join</button></form>`;
    },
    more: (room, status, before) => before || `<form novalidate class="stack" data-kind="join"><h3 data-head>Bring more</h3>${amountField(room)}${ballotChoices(room)}<p>The new ballot replaces your old one and speaks for everything you have here.</p>
<div class="actions"><button type="submit" class="btn">Seal the ballot and send</button>${back}</div></form>`,
    ballot: (room, status, before) => before || `<form novalidate class="stack" data-kind="ballot"><h3 data-head>Send a new ballot</h3>${ballotChoices(room)}<p>It replaces the old one. Everybody sees that you sent a new ballot. Nobody sees whether it says something else.</p>
<div class="actions"><button type="submit" class="btn">Seal and send</button>${back}</div></form>`,
    leave: (room, status, before) => before || `<div class="stack"><h3 data-head>Leave the room</h3><p>You get all ${have(room)} back and your ballot is taken out, still sealed.${status === 'LastCall' ? ` If the room is no longer full then, ${belowFull(room, chainNow())}.` : ''}</p>
<div class="actions"><button type="button" class="btn" data-out>Leave with everything</button>${back}</div></div>`,
    inside(room, status) {
      return `<div class="stack"><div class="sealed"><p data-head><b>You are in with ${have(room)}.</b></p><p>${canVote(status) ? SEALED : 'Your ballot is sealed and final. Nobody can read it, not even you.'}</p></div>
${canVote(status) ? `<div class="actions"><button type="button" class="btn" data-open="ballot">Change my ballot</button>${canLeave(status) ? '<button type="button" class="btn line" data-open="leave">Leave the room</button>' : ''}${canBring(room, status) ? '<button type="button" class="link" data-open="more">Bring more</button>' : ''}</div>` : ''}
${status === 'Locked' ? `<p>You can take your tokens out from ${timeHere(unlockAt(room))}. Nobody can do it earlier.</p>` : ''}${status === 'Deciding' || status === 'Counting' ? `<p>The latest moment to have your tokens back: ${timeHere(unlockAt(room))}.</p>` : ''}${status === 'Counting' ? SELF_ANSWER : ''}</div>`;
    },
    out: (room, status, before) => `<div class="stack"><p data-head><b>You have ${have(room)} in this room.</b></p>${before || '<div class="actions"><button type="button" class="btn" data-out>Take everything out</button></div>'}<p class="muted">There is no deadline. Nobody else can take them.</p></div>`,
    waiting: (room) => `<p>Nobody else can join. Only the token's creator still can, with at least ${tokens(room.seat, { up: true })} $${esc(room.token.symbol)}:<br>${address(room.token.creator, 'the creator')}</p>${wallet ? '' : '<p><b>Is this you?</b></p><div class="actions"><button type="button" class="btn small" data-wallet="choose">Connect your wallet</button></div>'}`,
    answer: (room, status, before) => before || `<div class="stack"><h3 data-head>Open the answer</h3><p>Usually this takes one or two transactions: close the ballots, if nobody did it yet, and post the answer. If many wallets left this room early, a few more come first.</p>
<div class="actions"><button type="button" class="btn" data-answer>Ask Zama and post it</button>${back}</div></div>`,
    counting: () => `<div class="stack"><p>The ballots are final. There is nothing to do but wait.</p>${SELF_ANSWER}</div>`,
    closed: (room, status) => `<p>${isOver(status) ? '' : 'Nobody can join any more. '}<a href="/rooms">See the other rooms</a>${room.practice ? ' or <a href="/practice">start a new practice room</a>' : ''}.</p>`,
  };

  // ---- what the buttons do ----

  function wire() {
    const on = (selector, fn) => { for (const node of el.querySelectorAll(selector)) node.addEventListener('click', () => fn(node)); };
    on('[data-open]', (node) => { form = node.dataset.open || null; paint(); focusOn(el.querySelector('[data-head]')); });
    on('[data-max]', () => {
      const most = left(page.get().room);
      el.querySelector('#units').value = amount(mine.balance < most ? mine.balance : most);
      el.querySelector('#units-error').textContent = '';
    });
    on('[data-reread]', read);
    on('[data-kit]', getKit);
    on('[data-out]', takeOut);
    on('[data-answer]', answerMyself);
    const node = el.querySelector('form');
    if (!node) return;
    node.addEventListener('submit', (event) => { event.preventDefault(); submit(node); });
    node.addEventListener('change', ({ target }) => { if (target.name === 'ballot') node.querySelector('[data-ballot-error]').textContent = ''; });
    zama().then(({ warmUp }) => warmUp(), () => { /* it is loaded again when it is needed */ });
  }

  /** Runs the steps and then shows the room as it is afterwards. */
  async function act(steps, said, done) {
    busy = true;
    form = null;
    el.innerHTML = '<div data-run></div>';
    try {
      const running = run(el.firstElementChild, steps);
      focusOn(el.firstElementChild);
      bringIntoView(el);
      await running;
      announce(said);
      page.moved(done);
    } catch (error) {
      if (!(error instanceof Stopped)) throw error;
    } finally {
      busy = false;
      shown = '';
      await read();
      focusOn(el.querySelector('[data-head]'));
    }
  }

  /** The amount in the form, or null after saying what is wrong with it. */
  function readAmount(input, room) {
    const units = parseAmount(input.value);
    const wrong = units === null ? 'Type a number.'
      : units < smallest(room) ? `At least ${amount(smallest(room))}.`
        : units > left(room) ? `At most ${amount(left(room))}. One wallet brings at most a tenth of a full room.`
          : units > mine.balance ? `You have ${amount(mine.balance)}.` : '';
    el.querySelector('#units-error').textContent = wrong;
    input.setAttribute('aria-invalid', String(Boolean(wrong)));
    return wrong ? null : units;
  }

  function submit(node) {
    const { room } = page.get(), isJoin = node.dataset.kind === 'join', picked = node.elements.ballot.value;
    node.querySelector('[data-ballot-error]').textContent = picked ? '' : 'Choose lock or no.';
    const units = isJoin ? readAmount(node.elements.units, room) : 0n;
    if (units === null) { node.elements.units.focus(); return; }
    if (!picked) { node.querySelector('[name="ballot"]').focus(); return; }

    let lock = picked === 'lock', sealed; // the choice is only here, and only until it is sealed
    const sealStep = {
      text: 'Seal the ballot on this device',
      async work(tell) {
        tell({ note: 'This usually takes 5 to 25 seconds, the first time up to a minute. Keep this tab open.' });
        sealed = await (await zama()).seal(lock);
        lock = undefined;
      },
    };
    const id = BigInt(room.id), me = wallet.address, before = mine.units, wei = units * UNIT_WEI;
    if (!isJoin) {
      act([sealStep, txStep({ text: 'Send the sealed ballot', call: () => ({ ...contract, functionName: 'changeBallot', args: [id, ...sealed] }) })], SEALED, () => true);
      return;
    }
    const allow = txStep({
      text: `Allow the room to take ${amount(units)} $${room.token.symbol}`,
      async call() { await checkTerms(room); return { address: room.token.address, abi: ABI.erc20, functionName: 'approve', args: [ADDR.rooms, wei] }; },
    });
    const send = txStep({
      text: 'Send the tokens and the sealed ballot',
      async call() { await checkTerms(room); return { ...contract, functionName: 'join', args: [id, units, ...sealed] }; },
    });
    act([...(mine.allowance >= wei ? [] : [allow]), sealStep, send], `You are in the room. ${SEALED}`,
      ({ members }) => !members || members.some((m) => m.wallet === me && m.left === null && BigInt(m.units) >= before + units));
  }

  function takeOut() {
    const { room } = page.get(), me = wallet.address;
    act([txStep({ text: `Take out ${amount(mine.units)} $${room.token.symbol}`, call: () => ({ ...contract, functionName: 'takeOut', args: [BigInt(room.id)] }) })],
      'Everything is back in your wallet.', ({ members }) => !members?.some((m) => m.wallet === me && m.left === null));
  }

  function answerMyself() {
    const { room } = page.get(), args = [BigInt(room.id)], handle = async () => (await readRoom(room.id)).enough;
    const send = (functionName) => txStep({ text: 'Close the ballots', call: () => ({ ...contract, functionName, args }) }), close = send('close');
    let answer;
    act([
      { text: close.text, async work(tell) {
        if (!/^0x0*$/.test(await handle())) return; // often done already
        for (let rest = await unsettled(room.id); rest > AT_ONCE; rest -= AT_ONCE) await send('settle').work(tell);
        await close.work(tell);
      } },
      { text: 'Ask Zama for the one answer', sent: true, async work() { answer = await (await zama()).publicAnswer(await handle()); } },
      txStep({ text: 'Post it with the signatures', call: () => ({ ...contract, functionName: 'postAnswer', args: [...args, answer.enough, answer.proof] }) }),
    ], 'The answer is posted.', ({ room: next }) => next.answer !== 0);
  }

  async function getKit() {
    kit = 'coming';
    paint();
    try {
      const { units } = await api.practiceKit(wallet.address); // 0 when only the gas was missing
      for (let i = 0; ; i++) { // the node may need a moment to see it
        await Promise.all([read(), refreshBalance()]);
        if (mine.balance >= BigInt(units) && (wallet.balance ?? 0n) >= FEE.join) break;
        if (i === 20) throw new Problem('The kit is not in your wallet yet. Try again in a minute.');
        await new Promise((done) => setTimeout(done, 1000));
      }
      kit = null;
    } catch (error) {
      kit = explain(error).text;
    }
    paint();
  }

  onWallet(() => { if (!mine || !wallet) read(); else paint(); });
  ready.then(read);
  return {
    /** After new data of the room or a new status. `isNew`: something moved, so look at the chain again. */
    update(isNew) { if (isNew) read(); else paint(); },
    /** What this wallet has in the room, or null when that is not known. */
    get units() { return mine?.units ?? null; },
  };
}
