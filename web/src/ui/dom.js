// Small helpers for pages in the browser.
import { ADDR } from '../../../shared/addresses.js';
import { utc } from '../../../shared/format.js';

/** The first match, as in CSS. */
export const $ = (selector, root = document) => root.querySelector(selector);

/** The name under which something about rooms is stored. Room numbers start again with every new contract. */
export const keyOf = (name) => `nm-${name}:${ADDR.rooms}`;

/** Moves the keyboard and the screen reader to a heading, after the part under it was replaced. */
export function focusOn(heading) {
  if (!heading) return;
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
}

/** Scrolls to what a press has changed, when its start is not on the screen. Not for what a poll has changed. */
export function bringIntoView(el) {
  const { top } = el.getBoundingClientRect(), covered = parseFloat(getComputedStyle(el).scrollMarginTop);
  if (top >= covered && top < innerHeight * 0.7) return;
  el.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

/** Tells screen readers about a change. For events, never for each tick of a countdown. */
export function announce(text) {
  $('#live').textContent = text;
}

/** Replaces the content only when it is different, so that a poll neither flickers nor takes the focus away. */
export function put(el, html) {
  if (!el || el.shown === html) return false;
  el.shown = html;
  el.innerHTML = html;
  localTimes(el);
  return true;
}

const LOCAL = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
/**
 * Puts the visitor's own local time in the tooltip of every <time> inside `root`. A phone has no tooltips, so the times
 * of `timeHere` in parts.js show it in the text.
 */
export function localTimes(root = document) {
  for (const el of root.querySelectorAll('time[datetime]')) {
    const at = new Date(el.dateTime);
    el.title = `${LOCAL.format(at)} your time`;
    if ('here' in el.dataset && at.getTimezoneOffset()) el.textContent = `${el.title} (${utc(at / 1000)})`;
  }
}

/** Makes every copy button of the page work, also the ones added later. Call it once. */
function listenForCopy() {
  document.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-copy]');
    if (!button || button.dataset.busy) return;
    const before = button.innerHTML;
    button.dataset.busy = 'true';
    try {
      await navigator.clipboard.writeText(button.dataset.copy);
      button.textContent = 'Copied';
    } catch {
      button.textContent = 'Select the text to copy it';
    }
    announce(button.textContent);
    setTimeout(() => { button.innerHTML = before; delete button.dataset.busy; }, 1800);
  });
}

/** Runs `paint` now and as each second starts, not while the tab is hidden. Returns a function that stops it. */
export function everySecond(paint) {
  let timer;
  const tick = () => {
    clearTimeout(timer);
    timer = setTimeout(tick, 1005 - (Date.now() % 1000));
    if (!document.hidden) paint();
  };
  tick();
  document.addEventListener('visibilitychange', tick);
  return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', tick); };
}

// ---- the time of the chain ----

let ahead = -Infinity; // seconds that the chain is ahead of this device. Blocks are always a little old, so the largest counts.
/** Gets the `now` of every answer, and from then on `chainNow` is right even where the clock of the device is not. */
export const learnTime = (now) => { if (now) ahead = Math.max(ahead, now - Date.now() / 1000); };
export const chainNow = () => Math.floor(Date.now() / 1000 + (Number.isFinite(ahead) ? ahead : 0));

// ---- every page ----

const LAST = 'nm-wallet'; // which wallet was used, see wallet.js

/** Copy buttons and the wallet button of the header. The code of the wallet is heavy, so it loads when it is needed. */
export function startPage() {
  listenForCopy();
  localTimes();
  const button = $('#wallet-button'), load = () => import('../gate.js');
  if (localStorage.getItem(LAST)) button.textContent = 'Your wallet';
  document.addEventListener('click', async (event) => {
    const target = event.target.closest('[data-wallet]');
    if (target) (await load()).onWalletButton(target);
  });
  if (localStorage.getItem(LAST)) load().then(({ ready }) => ready);
}
