import { $, chainNow, learnTime, put, startPage } from '../ui/dom.js';
import { api } from '../ui/api.js';
import { emptyRows, notice, runningRooms, roomRow } from '../ui/parts.js';

startPage();

const EMPTY = {
  open: { title: 'No room is running right now.', text: 'You can open one for a token you hold, or try a practice room.' },
  locked: { title: 'No room is locked right now.', text: 'A room is listed here after two thirds of its tokens said lock.' },
  over: { title: 'No room is over yet.', text: 'Rooms stay listed here after their lock, or when they ended without one.' },
};
const list = $('#list'), more = $('#more'), choice = $('#filter');
let rooms = [], next = null, turn = 0, isChosen = location.hash.slice(1) in EMPTY;

async function load(cursor = '') {
  let filter = $('input:checked', choice).value;
  const mine = ++turn;
  if (!cursor) { put(list, emptyRows(3)); more.hidden = true; }
  list.setAttribute('aria-busy', 'true');
  try {
    const answer = await (isChosen ? api.rooms({ filter, cursor }) : api.firstRooms());
    if (mine !== turn) return;
    if (!isChosen) {
      ({ filter } = answer);
      select(filter);
    }
    learnTime(answer.now);
    rooms = cursor ? [...rooms, ...answer.rooms] : answer.rooms;
    ({ next } = answer);
    put(list, rooms.length
      ? filter === 'open' ? runningRooms(rooms, chainNow()) : `<ul class="rooms">${rooms.map((room) => roomRow(room, chainNow())).join('')}</ul>`
      : notice({ ...EMPTY[filter], html: '<a class="btn small" href="/open">Open a room</a><a class="btn line small" href="/practice">Practice</a>' }));
  } catch (error) {
    if (mine !== turn) return;
    put(list, notice({ kind: 'problem', title: 'The list is not here.', text: error.message, html: '<button type="button" class="btn small" data-again>Try again</button>' }));
    next = null;
  }
  more.hidden = !next;
  list.removeAttribute('aria-busy');
}

function select(filter) {
  $(`[value="${filter}"]`, choice).checked = true;
  isChosen = true;
}
if (isChosen) select(location.hash.slice(1));
choice.addEventListener('change', ({ target }) => { isChosen = true; history.replaceState(null, '', `#${target.value}`); load(); });
more.addEventListener('click', () => load(next));
list.addEventListener('click', ({ target }) => { if (target.closest('[data-again]')) load(); });
load();
