import { $, learnTime, chainNow, put, startPage } from '../ui/dom.js';
import { api } from '../ui/api.js';
import { emptyRows, notice, runningRooms } from '../ui/parts.js';
import { mountPlan } from '../room-plan.js';
import { BEATS } from '../story.js';

startPage();

// ---- the story, played once. It ends standing still, as the real thing does ----

const box = $('#story'), say = $('#story-say'), again = $('#story-again'), other = $('#story-other');
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
let ending = 'yes', run = 0, plan;

function show({ scene, say: text }) {
  if (!plan) plan = mountPlan(box, scene, { label: 'A room seen from above, with people who hold sealed envelopes.' });
  else plan.update(scene);
  if (say.textContent !== text) say.textContent = text;
}

async function play(beats) {
  const mine = ++run;
  again.hidden = other.hidden = true;
  for (const beat of beats) {
    if (mine !== run) return;
    show(beat);
    if (beat.wait) await pause(beat.wait);
    while (document.hidden) await pause(500);
  }
  if (mine !== run) return;
  again.hidden = other.hidden = false;
  other.textContent = ending === 'yes' ? 'Show what happens on a no' : 'Show what happens on a yes';
}

again.addEventListener('click', () => play([...BEATS.start, ...BEATS[ending]]));
other.addEventListener('click', () => {
  ending = ending === 'yes' ? 'no' : 'yes';
  play([BEATS.start.at(-1), ...BEATS[ending]]);
});
if (calm) play(BEATS.yes);
else {
  show(BEATS.start[0]);
  new IntersectionObserver(([{ isIntersecting }], observer) => { // whoever sees the picture sees it from the start
    if (!isIntersecting) return;
    observer.disconnect();
    play([...BEATS.start, ...BEATS.yes]);
  }, { threshold: 0.5 }).observe(box);
}

// ---- rooms right now ----

const list = $('#open-rooms');
put(list, emptyRows());
try {
  const { now, rooms, filter } = await api.firstRooms();
  learnTime(now);
  if (filter === 'over') $('#open-now').textContent = 'The last rooms';
  put(list, rooms.length
    ? runningRooms(rooms, chainNow(), 4)
    : notice({ title: 'There are no rooms yet.', text: 'Open the first one for a token you hold, or try a practice room.', html: '<a class="btn small" href="/open">Open a room</a><a class="btn line small" href="/practice">Practice</a>' }));
} catch (error) {
  put(list, notice({ kind: 'problem', title: 'The list is not here.', text: error.message }));
}
list.removeAttribute('aria-busy');
