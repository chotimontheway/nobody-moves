// Follow a room: saved on this device at once, and a notice from the browser if the visitor wants one.
import { ApiError, api } from './ui/api.js';
import { keyOf } from './ui/dom.js';
import { openSheet } from './ui/sheet.js';
import { esc } from '../../shared/format.js';

const KEY = keyOf('following');

/** Numbers of the rooms this device follows, newest first. */
export function following() {
  try { return JSON.parse(localStorage.getItem(KEY)) ?? []; } catch { return []; }
}
const save = (ids) => localStorage.setItem(KEY, JSON.stringify(ids));

const canNotify = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const isApple = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isInstalled = () => matchMedia('(display-mode: standalone)').matches;

/** This device's push subscription, or undefined. */
async function subscription() {
  if (!canNotify() || Notification.permission !== 'granted') return undefined;
  const worker = await navigator.serviceWorker.getRegistration('/');
  return await worker?.pushManager.getSubscription() ?? undefined;
}

/** Asks the browser and gives the subscription to our server. Only ever called from a tap. */
async function turnOn(id) {
  if (await Notification.requestPermission() !== 'granted') return false;
  await navigator.serviceWorker.register('/sw.js');
  const worker = await navigator.serviceWorker.ready;
  const push = await worker.pushManager.getSubscription()
    ?? await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: (await api.pushKey()).key });
  await api.subscribe(push.toJSON(), id);
  return true;
}

const CLOSE = '<button type="button" class="btn line small" data-close>Close</button>';
const STOP = '<button type="button" class="link" data-stop>Stop following</button>';
const SAVED = 'The room is saved on this device and listed under My rooms.';
const ABOUT = 'when the room is full and how long people can still leave, when it gathers again, one hour before the ballots close, when the answer is there, and when everything can be taken out. Nothing else.';

const sheet = (title, text, buttons) => openSheet({ title, html: `<p>${text}</p><div class="actions">${buttons}</div>` });

/** What to say when there is nothing to ask, by what this browser can do. */
function showState(isOn) {
  const say = (text) => sheet('You follow this room', text, CLOSE + STOP);
  if (isOn) return say(`Notices are on. You get one ${ABOUT}`);
  if (!canNotify() && isApple() && !isInstalled()) {
    return say(`${SAVED} On iPhone, notices work after you add this site to your Home Screen. Tap Share, then Add to Home Screen, then open it from there and tap Follow.`);
  }
  if (!canNotify()) return say(`${SAVED} This browser cannot show notices.`);
  return say(`${SAVED} Your browser is blocking notices from this site. You can change that in its settings.`);
}

/** Our server or the browser did not answer. The errors of our server are sentences, the others are not. */
const showFailure = (error) => sheet('Notices are not on', `${error instanceof ApiError ? esc(error.message) : 'The browser did not answer. Try again in a minute.'} ${SAVED}`,
  `<button type="button" class="btn small" data-notify>Try again</button>${CLOSE}`);

/** Makes the Follow button of a room page work. `isOver` tells whether the room still has any news to come. */
export function startFollow(button, id, isOver) {
  const paint = () => { button.textContent = following().includes(id) ? 'Following' : 'Follow'; };
  button.setAttribute('aria-haspopup', 'dialog');

  async function open() {
    if (!following().includes(id)) save([id, ...following()]);
    paint();
    if (isOver()) { sheet('You follow this room', `${SAVED} It is over, so there is nothing left to tell you.`, CLOSE + STOP); return; }
    try {
      const push = await subscription();
      if (push) await api.subscribe(push.toJSON(), id); // allowed before: no need to ask again
      if (push || !canNotify() || Notification.permission === 'denied') showState(Boolean(push));
      else sheet('You follow this room', `${SAVED} Your browser can also tell you ${ABOUT}`, `<button type="button" class="btn small" data-notify>Turn on notices</button>${CLOSE}${STOP}`);
    } catch (error) {
      showFailure(error);
    }
  }

  async function stop() {
    save(following().filter((other) => other !== id));
    paint();
    const push = await subscription();
    if (push) await api.unsubscribe(push.toJSON(), id).catch(() => { /* the server forgets a dead subscription by itself */ });
  }

  document.addEventListener('click', ({ target }) => {
    const ask = target.closest('[data-notify]');
    if (ask) {
      ask.disabled = true;
      ask.textContent = 'Turning on';
      turnOn(id).then(showState, showFailure);
    }
    if (target.closest('[data-stop]')) { target.closest('dialog').close(); stop(); }
  });
  button.addEventListener('click', open);
  paint();
}
