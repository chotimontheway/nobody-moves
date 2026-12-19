// /w/ADDRESS for any wallet, and /me for the connected one, with what it can do and the rooms this device follows.
import { $, chainNow, learnTime, put, startPage } from '../ui/dom.js';
import { api } from '../ui/api.js';
import { address, emptyRows, notice, roomRow } from '../ui/parts.js';
import { esc } from '../../../shared/format.js';
import { isOurs } from '../../../shared/addresses.js';
import { canLeave, canVote, isOver, statusAt } from '../../../shared/status.js';
import { tokens } from '../words.js';

startPage();

const isMe = location.pathname === '/me';
const list = $('#list');

/** What this wallet can do in a room now, most urgent first. */
function doable({ room, left }) {
  const status = statusAt(room, chainNow());
  if (left !== null) return null;
  if (isOver(status)) return { order: 1, text: 'You can take everything out' };
  if (status === 'LastCall') return { order: 0, text: 'Last call: you can still leave' };
  if (canLeave(status)) return { order: 3, text: 'You can change your ballot or leave' };
  return canVote(status) ? { order: 2, text: 'You can still change your ballot' } : null;
}

async function show(wallet) {
  put(list, emptyRows(2));
  try {
    const { now, rooms } = await api.wallet(wallet);
    learnTime(now);
    const row = (entry, extra) => roomRow(entry.room, chainNow(), { extra });
    const what = ({ room, units, left }) => `${left === null ? (isMe ? 'You have' : 'Has') : 'Had'} ${tokens(units)} in it`;
    const todo = isMe ? rooms.map((entry) => ({ entry, can: doable(entry) })).filter(({ can }) => can).sort((a, b) => a.can.order - b.can.order) : [];
    if (todo.length) put($('#todo'), `<h2>What you can do now</h2><ul class="rooms">${todo.map(({ entry, can }) => row(entry, `${can.text}. ${what(entry)}`)).join('')}</ul>`);
    const rest = rooms.filter((entry) => !todo.some((t) => t.entry === entry));
    put(list, rest.length || !rooms.length
      ? `<h2>${todo.length ? 'Your other rooms' : isMe ? 'Your rooms' : 'Rooms'}</h2>${rest.length ? `<ul class="rooms">${rest.map((entry) => row(entry, what(entry))).join('')}</ul>` : notice({ title: 'No rooms yet.', text: 'This wallet has never been in a room.', html: '<a class="btn small" href="/rooms">See the rooms</a><a class="btn line small" href="/practice">Practice</a>' })}`
      : '');
  } catch (error) {
    if (error.name !== 'ApiError') throw error;
    put(list, notice({ kind: 'problem', title: 'We cannot list the rooms right now.', text: error.message }));
  }
  list.removeAttribute('aria-busy');
}

if (isMe) {
  document.title = 'My rooms: Nobody Moves';
  put($('#title'), 'My rooms');
  const [{ gate, ready }, walletModule, { following }] = await Promise.all([import('../gate.js'), import('../wallet.js'), import('../follow.js')]);
  let shown;
  const onWallet = (wallet) => {
    put($('#who'), wallet ? `${address(wallet.address, 'your address')}${wallet.practice ? '<br><span class="muted">Your practice wallet</span>' : ''}` : '');
    if (!wallet) { put(list, gate(0n, { title: 'Connect your wallet to see its rooms.', text: 'We only read its address.' })); list.removeAttribute('aria-busy'); return; }
    if (wallet.address !== shown) { shown = wallet.address; show(wallet.address); }
  };
  walletModule.onWallet(onWallet);
  onWallet(await ready);

  const ids = following(), found = (await Promise.all(ids.map((id) => api.room(id).catch(() => null)))).filter(Boolean);
  if (ids.length) {
    if (found.length) learnTime(found[0].now);
    put($('#followed'), `<h2>Rooms you follow</h2>${found.length ? `<ul class="rooms">${found.map(({ room }) => roomRow(room, chainNow())).join('')}</ul>` : '<p>We cannot read them right now.</p>'}<p class="muted">Saved only on this device.</p>`);
  }
} else {
  const wallet = location.pathname.split('/')[2] ?? '';
  if (/^0x[0-9a-fA-F]{40}$/.test(wallet)) {
    put($('#who'), `${address(wallet, 'this wallet')}${isOurs(wallet) ? '<br><span class="muted">This is one of our own test wallets.</span>' : ''}`);
    show(wallet);
  } else {
    put($('#who'), `${esc(wallet)} is not a wallet address.`);
    list.removeAttribute('aria-busy');
  }
}
