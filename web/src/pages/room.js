import { $, announce, bringIntoView, chainNow, everySecond, learnTime, put, startPage } from '../ui/dom.js';
import { api } from '../ui/api.js';
import { notice, time, timeHere } from '../ui/parts.js';
import { mountPlan, sceneOf } from '../room-plan.js';
import { isOurs } from '../../../shared/addresses.js';
import { esc, short, words } from '../../../shared/format.js';
import { isOver, nextChange, statusAt } from '../../../shared/status.js';
import { atLength, onlyOursPlayed, terms, tokens } from '../words.js';
import { aboutPerson, memberTable, secrecy, supply, timeline, wasCounted } from '../room/sections.js';
import { guide } from '../room/guide.js';
import { startFollow } from '../follow.js';

startPage();

const id = /^\/r\/(\d{1,12})$/.exec(location.pathname)?.[1];
let data = null; // the last answer: { room, members, events, split }. Without our server only `room`, the others are null
let status = null, scene = null, plan = null, action = null, pointed = null, me;
let atVote; // the room was over and empty when this page opened, so the picture shows who was there at the vote. Never decided again
const whole = { members: false, events: false }; // which lists are shown in full

// ---- drawing ----

/** Everything that depends on the data or the status. Once per change, not once per second. */
function paint() {
  const { room, members, events, split } = data, symbol = `$${room.token.symbol}`;
  document.title = `${symbol}, room ${room.id}: Nobody Moves`;
  put($('#title'), `${esc(symbol)}, room ${esc(room.id)}`);
  put($('#about'), `<a href="/t/${esc(room.token.address)}">${esc(room.token.name)}</a>. ${room.practice ? 'A practice room. ' : ''}${esc(terms(room))}.${room.openedAt ? ` Opened ${time(room.openedAt)}.` : ''}${!room.practice && members?.length && members.every((m) => isOurs(m.wallet)) ? ' <b>Every wallet in this room is ours. We filled it as a test.</b>' : ''}${onlyOursPlayed(room, status) ? ' <b>Every wallet in this room was ours. We played it as a test.</b>' : ''}`);
  $('#main').classList.toggle('is-practice', room.practice);

  const { line, clock } = atLength(room, status, chainNow()), isNews = plan && $('#line').textContent !== line;
  put($('#line'), esc(line));
  if (isNews) announce(line);
  put($('#clock'), clock ? `<p class="clock-label">${clock.label}</p><p class="clock-time" id="clock-time"></p><p class="muted">${timeHere(clock.at)}</p>` : '');

  atVote ??= Boolean(members && isOver(status) && room.fullTotal && BigInt(room.total) === 0n);
  const [drawn, people] = atVote ? [{ ...room, total: room.fullTotal }, members.filter((m) => wasCounted(room, m)).map((m) => ({ ...m, left: null }))] : [room, members];
  scene = { ...sceneOf(drawn, people, { status, me, label: (m) => `${m.wallet}, ${tokens(m.units)} ${symbol}${m.wallet === me ? ', you' : ''}` }), atVote };
  if (status === 'LastCall') scene.sign.time = short(room.leaveUntil - chainNow());
  if (plan) plan.update(scene);
  else if (atVote) plan = mountPlan($('#plan'), scene, { label: 'The room from above, with the people who were there at the vote. The table below says who they were.' });
  else plan = mountPlan($('#plan'), scene, { label: 'The room from above. The arrow keys go from person to person. The table below says the same.', onPoint: (key) => { pointed = key; paintPerson(); } });
  paintPerson();

  if (members) {
    put($('#secrecy'), secrecy(room, members, events, status, me));
    put($('#members'), memberTable({ ...room, status }, members, me, whole.members));
    put($('#timeline'), timeline(room, events, me, whole.events));
  }
  put($('#supply'), split ? supply(room, split) : '');
  $('#room').removeAttribute('aria-busy');
  tick();
}

const paintPerson = () => put($('#who'), aboutPerson(data.room, data.members, pointed, me, status, atVote));

/** What goes with the clock. The clock of a locked room is in words, so that hardly anything on the page moves either. */
function tick() {
  const { room } = data, now = chainNow(), next = statusAt(room, now);
  if (next !== status) {
    status = next;
    paint();
    action?.update(true);
    look(15);
    return;
  }
  const { text, clock } = atLength(room, status, now), label = $('#clock-time');
  let rest = '';
  put($('#meaning'), esc(text));
  if (clock) {
    const left = clock.at - now;
    rest = clock.calm ? words(left) : short(left);
    if (label.textContent !== rest) label.textContent = rest;
    if (status === 'LastCall') plan.update(scene = { ...scene, sign: { ...scene.sign, time: rest } });
  }
  guide($('#guide'), data, status, me, action?.units, rest);
}

// ---- loading ----

let timer, quickUntil = 0, isCaughtUp = null;

/** Look again in a second, and then often for a while, because something has just changed. */
function look(seconds) {
  quickUntil = Date.now() + seconds * 1000;
  clearTimeout(timer);
  timer = setTimeout(load, 1000);
}

/** Seconds to the next look: many while nothing can happen, few near a change and in practice rooms. */
function pace() {
  if (!data) return 15;
  if (Date.now() < quickUntil || status === 'Counting') return 2;
  if (data.room.practice) return status === 'Gathering' ? 2 : 4;
  const at = nextChange(data.room, chainNow());
  if (at !== null && at - chainNow() < 20) return 4;
  return at === null || status === 'Locked' ? 60 : 12;
}

let lastKey = '';
function show(answer) {
  const isFirst = !data;
  learnTime(answer.now);
  data = { ...answer, room: { ...answer.room, id } };
  const { total, members, answer: result, leaveUntil } = data.room, key = [total, members, result, leaveUntil, data.events?.length].join();
  const next = statusAt(data.room, chainNow()), isNew = key !== lastKey || next !== status;
  lastKey = key;
  status = next;
  if (isNew) paint(); else tick();
  if (isFirst) start();
  action?.update(isNew);
  if (isCaughtUp?.(data)) { isCaughtUp = null; quickUntil = 0; }
}

const OLD = 60; // seconds that our server may be behind the chain

async function load() {
  clearTimeout(timer);
  if (document.hidden && data) return; // it goes on when somebody looks again
  let seconds;
  try {
    const answer = await api.room(id);
    // The data is old, or the clock of this device is wrong. The chain knows which, and after that so does chainNow.
    const real = chainNow() - answer.now > OLD ? await fromContract(answer).catch(() => null) : null, isBehind = real && real.now - answer.now > OLD;
    show(isBehind ? real : answer);
    put($('#problem'), isBehind ? notice({ title: 'Our server is behind.', text: 'So this page reads the room from the chain. The list of people and the history may be old.' }) : '');
    seconds = isBehind ? 15 : pace();
  } catch (error) {
    if (error.name !== 'ApiError') throw error;
    if (!(await withoutServer(error))) { missing(); return; }
    seconds = error.status === 404 ? 4 : 15;
  }
  timer = setTimeout(load, seconds * 1000);
}

/** The room from the contract, with the people and the history of `known`. Null when there is no such room. */
async function fromContract(known) {
  const real = await (await import('../room/onchain.js')).fromChain(id);
  if (real) learnTime(real.now);
  return real && known?.members ? { ...known, now: real.now, room: { ...known.room, ...real.room } } : real;
}

/** Our server does not answer, or does not know the room yet. False: the contract does not know it either. */
async function withoutServer(error) {
  const isNew = error.status === 404;
  let answer;
  try {
    answer = await fromContract(data);
  } catch {
    put($('#problem'), notice({ kind: 'problem', title: 'We cannot read the room right now.', text: isNew ? 'Our server does not know it, and the chain does not answer.' : error.message, html: '<button type="button" class="btn small" data-again>Try again</button>' }));
    if (!data) { put($('#line'), 'No connection'); put($('#about'), 'The room itself is on the chain and is not affected.'); }
    return true;
  }
  if (!answer) return false;
  show(answer);
  put($('#problem'), isNew ? notice({ title: 'This room is very new.', text: 'Our server has not read it yet, so this page reads it from the chain. The list of people comes in a moment.' }) : notice({ title: 'Our server is down, the room is not.', text: 'This page now reads the room from the chain. Everything can still be done here. The list of people and the history may be old or missing.' }));
  return true;
}

function missing() {
  document.title = 'No such room: Nobody Moves';
  $('#room').hidden = true;
  put($('#problem'), '<div class="page-top"><h1>There is no room here.</h1><p class="lead read">Room numbers start again with every new version of the contract, so an old link may lead to nothing.</p><div class="actions"><a class="btn" href="/rooms">See all rooms</a><a class="btn line" href="/open">Open a room</a></div></div>');
}

// ---- start ----

/** As soon as there is a room to show, also when the first try failed. */
async function start() {
  everySecond(tick);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
  // Wallets and the chain need a lot of code. Looking needs none of it, so it comes last.
  const [{ mountAction }, walletModule] = await Promise.all([import('../room/action.js'), import('../wallet.js')]);
  const onWallet = (wallet) => { if (wallet?.address !== me) { me = wallet?.address; paint(); } };
  walletModule.onWallet(onWallet);
  onWallet(walletModule.wallet);
  const box = $('#action');
  action = mountAction(box, {
    get: () => ({ room: data.room, status }),
    moved(done) {
      isCaughtUp = done;
      look(30);
      const { top, bottom } = box.getBoundingClientRect();
      if (bottom > 0 && top < innerHeight) bringIntoView($('#now')); // whoever still looks at the steps sees the room next
    },
  });
}

document.addEventListener('click', ({ target }) => {
  const list = target.closest('[data-more]')?.dataset.more;
  if (list) { whole[list] = !whole[list]; paint(); }
  if (target.closest('[data-again]')) load();
});
$('#share').dataset.copy = location.origin + location.pathname;

if (id) {
  const follow = $('#follow');
  startFollow(follow, id, () => isOver(status));
  follow.disabled = false;
  load();
} else missing();
