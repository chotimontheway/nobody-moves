import { parseEventLogs } from 'viem';
import { $, announce, chainNow, learnTime, put, startPage } from '../ui/dom.js';
import { api } from '../ui/api.js';
import { addressText, notice, timeHere } from '../ui/parts.js';
import { ABI, ADDR } from '../../../shared/chain.js';
import { esc, percent, words } from '../../../shared/format.js';
import { CHOICES, USUAL, limitsOf } from '../../../shared/rules.js';
import { LAST_CALL } from '../../../shared/status.js';
import { FEE, gate, ready } from '../gate.js';
import { Problem, explain } from '../errors.js';
import { Stopped, run, txStep } from '../run.js';
import { onWallet } from '../wallet.js';
import { tokens } from '../words.js';

startPage();
addEventListener('pageshow', (event) => { if (event.persisted) location.reload(); }); // Back from the new room: start again

let token = null, terms = { ...USUAL };

// ---- the token ----

const picker = $('#picker'), found = $('#found'), search = $('#search');
let newest = 0, timer, list = [];

const name = (t) => `<b>$${esc(t.symbol)}</b> ${esc(t.name)}<small>${addressText(t.address)}</small>`;

function pick(t) {
  token = t;
  picker.hidden = Boolean(t);
  put($('#picked'), t ? `<div class="box picked"><span>${name(t)}</span><button type="button" class="link" id="change">Change<span class="sr"> the token</span></button></div>` : '');
  history.replaceState(null, '', t ? `?token=${t.address}` : location.pathname);
  paint();
}

async function look() {
  const query = search.value.trim(), mine = ++newest;
  try {
    const { tokens: next, now } = await api.tokens(query);
    if (mine !== newest) return;
    learnTime(now);
    paint();
    list = next;
    put(found, list.length
      ? `<ul class="picks">${list.map((t, i) => `<li><button type="button" value="${i}">${name(t)}</button></li>`).join('')}</ul>`
      : `<p>${/^0x[0-9a-f]{40}$/i.test(query) ? 'This test version does not know this token. It only takes plain tokens from our own copy of OpenFour, like our test token $HUDL.' : 'No token with this name here. Paste its full address instead.'}</p>`);
  } catch (error) {
    if (mine === newest) put(found, `<p class="error">${esc(error.message)}</p>`);
  }
}
search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(look, 250); });
$('#picker').addEventListener('submit', (event) => { event.preventDefault(); clearTimeout(timer); look(); });
document.addEventListener('click', ({ target }) => {
  const button = target.closest('.picks button');
  if (button) { pick(list[button.value]); $('#change').focus(); }
  if (target.closest('#change')) { pick(null); search.focus(); look(); }
});

// ---- the choices ----

const form = $('#terms');
const LABELS = { goalBps: (v) => `${v / 100}%`, gather: words, window: words, lock: words };
for (const [key, values] of Object.entries(CHOICES)) {
  $(`[data-choice="${key}"]`).innerHTML = values.map((value) => `<label><input type="radio" name="${key}" value="${value}" autocomplete="off">${LABELS[key](value)}</label>`).join('');
}
function fill() {
  for (const key of Object.keys(CHOICES)) form.elements[key].value = String(terms[key]);
  form.elements.creatorSeat.checked = terms.creatorSeat;
  paint();
}
form.addEventListener('change', () => {
  for (const key of Object.keys(CHOICES)) terms[key] = Number(form.elements[key].value);
  terms.creatorSeat = form.elements.creatorSeat.checked;
  paint();
});
$('#usual').addEventListener('click', () => { terms = { ...USUAL }; fill(); });

// ---- what it means, in numbers ----

const isUsual = () => Object.entries(USUAL).every(([key, value]) => terms[key] === value);
let busy = false;

function paint() {
  $('#usual').hidden = isUsual();
  const supply = token && BigInt(token.supplyUnits), limits = token && limitsOf(supply, terms), symbol = token && `$${esc(token.symbol)}`;
  const last = chainNow() + terms.gather + LAST_CALL + terms.window + terms.lock;
  const full = token ? `<b>${tokens(limits.full, { up: true })} ${symbol}</b>` : `<b>${percent(BigInt(terms.goalBps) * 3n, 20_000n)} of the supply</b>`;
  put($('#summary'), `<ol class="means num">
<li>People have <b>${words(terms.gather)}</b> to bring ${full} together${token ? `, which is ${percent(BigInt(terms.goalBps) * 3n, 20_000n)} of the supply` : ''}. That is one and a half times the goal.</li>
<li>One wallet brings at most ${token ? `<b>${tokens(limits.cap)} ${symbol}</b>` : 'a tenth of that'}, so <b>at least ten wallets</b> are needed.${terms.creatorSeat ? ` One of them must be the token's creator${token ? `, with at least ${tokens(limits.seat, { up: true })} ${symbol}` : ''}.` : ''}</li>
<li>When it is full, everybody has <b>one hour</b> to leave. Then the door shuts and ballots can still change for <b>${words(terms.window)}</b>.</li>
<li>If two thirds of the tokens in the room say lock, everybody stays for <b>${words(terms.lock)}</b>. If not, everybody takes everything back.</li>
<li>If somebody joins, the tokens are back by <b>${timeHere(last)}</b> at the latest, whatever happens.</li></ol>`);
  if (busy) return;
  const missing = gate(FEE.open, { title: 'Opening a room needs a wallet.', text: 'It costs a small fee in test BNB. You do not have to join it yourself.' });
  put($('#go'), !token ? '<p class="muted">Choose a token first.</p>' : missing || '<button type="button" class="btn" id="open">Open this room</button>');
}

$('#go').addEventListener('click', async ({ target }) => {
  if (!target.closest('#open')) return;
  busy = true;
  put($('#go'), '<div></div>');
  const asked = { ...terms }, address = token.address;
  let id;
  try {
    await run($('#go').firstElementChild, [txStep({
      text: `Open a room for $${token.symbol}`,
      call: () => ({ address: ADDR.rooms, abi: ABI.rooms, functionName: 'openRoom', args: [address, asked] }),
      then({ logs }) {
        const opened = parseEventLogs({ abi: ABI.rooms, eventName: 'RoomOpened', logs }).find((log) => log.address.toLowerCase() === ADDR.rooms.toLowerCase());
        if (!opened) throw new Problem('The transaction went through, but we do not find the new room in it. Look at the list of rooms.');
        ({ id } = opened.args);
      },
    })]);
  } catch (error) {
    if (!(error instanceof Stopped)) throw error;
    busy = false;
    paint();
    return;
  }
  announce('The room is open.');
  put($('#go'), '<p><b>The room is open.</b> Taking you there.</p>');
  for (let i = 0; i < 12; i++) { // our server needs a moment to see it
    if (await api.room(String(id)).then(() => true, () => false)) break;
    await new Promise((done) => setTimeout(done, 1000));
  }
  location.href = `/r/${id}`;
});

onWallet(paint);
fill();
ready.then(paint);
const wanted = new URLSearchParams(location.search).get('token');
if (wanted) {
  try { const { token: found, now } = await api.token(wanted); learnTime(now); pick(found); } catch (error) { put($('#picked'), notice({ kind: 'problem', text: explain(error).text })); look(); }
} else look();
