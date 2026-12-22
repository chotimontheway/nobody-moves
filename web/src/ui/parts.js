// Small pieces of HTML used on several pages. They return text.
// Everything passed in is plain text and is escaped here, except where a parameter is called `html`.
import { addressUrl, isOurs, tokenUrl, txUrl } from '../../../shared/addresses.js';
import { esc, utc } from '../../../shared/format.js';
import { isOver, statusAt } from '../../../shared/status.js';
import { drawPlan, sceneOf } from '../room-plan.js';
import { canJoin, inShort, terms, tokens, wallets } from '../words.js';

/** A moment as a <time>. Its tooltip gets the local time from `localTimes` in dom.js. */
export const time = (seconds, text = utc(seconds)) => `<time datetime="${new Date(seconds * 1000).toISOString()}">${esc(text)}</time>`;

/** The same for a moment that somebody plans with: the local time first, then UTC. */
export const timeHere = (seconds) => time(seconds).replace('<time', '<time data-here');

/** A full address. Where it needs two lines, it breaks in the middle and not two letters before its end. */
export const addressText = (wallet) => `<span class="addr">${esc(wallet.slice(0, 21))}<wbr>${esc(wallet.slice(21))}</span>`;

/** A button that copies. It works on every page that calls `startPage` from dom.js. */
export const copyButton = (text, what) => `<button type="button" class="link" data-copy="${esc(text)}">Copy<span class="sr"> ${esc(what)}</span></button>`;

const outside = (href, text, what) => `<a href="${esc(href)}" target="_blank" rel="noopener">${esc(text)}<span class="sr"> ${esc(what)}</span></a>`;
export const txLink = (hash, what) => outside(txUrl(hash), 'Transaction', what);

/** A full address with Copy and BscScan. */
export const address = (value, what, { token = false } = {}) => `${addressText(value)} <span class="nowrap">${copyButton(value, what)} ${outside(token ? tokenUrl(value) : addressUrl(value), 'BscScan', what)}</span>`;

/** One room as a list row. `extra` is one more line of plain text, for example what a wallet has in it. */
export function roomRow(room, now, { extra = '' } = {}) {
  const status = statusAt(room, now), { now: what, when } = inShort(room, status, now), name = `$${room.token.symbol}`;
  // After the end people take their tokens out, so a room that came to a vote shows who was there then.
  const voted = isOver(status) && room.fullTotal, seen = voted ? { ...room, total: room.fullTotal, members: room.fullMembers, creatorUnits: room.seat } : room;
  const kind = room.practice ? ', practice' : room.onlyOurs ? ', a test of ours' : isOurs(room.opener) ? ', opened by us' : '';
  // The seat of the creator comes on top of a full room, and "82 of 75" would look like a mistake.
  const amount = BigInt(seen.total) > BigInt(room.full) ? `${tokens(seen.total)} tokens` : `${tokens(seen.total)} of ${tokens(room.full, { up: true })}`;
  return `<li><a class="room-row num" href="/r/${esc(room.id)}">${drawPlan(sceneOf(seen, null, { status, size: 'small' }), { width: 168, size: 'small' })}
<span><b>${esc(name)}</b><span>${esc(room.token.name)}, room ${esc(room.id)}${kind}</span>${extra && `<span class="big">${esc(extra)}</span>`}</span>
<span><span class="big">${esc(what)}</span><span>${esc(when)}</span></span>
<span><span class="big">${esc(amount)}</span><span>${esc(wallets(seen.members))}${voted ? ' took part' : ''}${room.onlyOurs ? ', all ours' : ''}. ${esc(terms(room))}</span></span></a></li>`;
}

/** Rooms that have not ended, first those that a visitor can still join. `most`: how many rows at most. */
export function runningRooms(rooms, now, most = Infinity) {
  const isFree = (room) => canJoin(room, statusAt(room, now)), list = [...rooms].sort((a, b) => isFree(b) - isFree(a)).slice(0, most);
  return `${rooms.some(isFree) ? '' : `<p class="none-free">Nobody can join ${list.length === 1 ? 'this room' : 'these rooms'} any more. <a href="/practice">Try a practice room</a> or <a href="/open">open your own</a>.</p>`}
<ul class="rooms">${list.map((room) => roomRow(room, now)).join('')}</ul>`;
}

/** Outlines in place of rows while a list loads. */
export const emptyRows = (count = 2) => `<ul class="rooms" aria-hidden="true">${'<li class="waiting"></li>'.repeat(count)}</ul>`;

/**
 * A message in the page: what happened, and one next step. Also for empty lists.
 * @param {{kind?: 'info'|'problem', title?: string, text: string, html?: string}} message html: buttons or links
 */
export const notice = ({ kind = 'info', title = '', text, html = '' }) =>
  `<div class="notice" data-kind="${kind}">${title && `<p class="notice-title">${esc(title)}</p>`}<p>${esc(text)}</p>${html && `<div class="actions">${html}</div>`}</div>`;

const TASK_WORDS = { next: 'Not started', now: 'In progress', done: 'Done', failed: 'Failed' };
/**
 * What an action is doing, one line at a time.
 * @param {{text: string, state: 'next'|'now'|'done'|'failed', note?: string, tx?: string}[]} tasks
 */
export const taskList = (tasks) => `<ol class="tasks">${tasks.map(({ text, state, note = '', tx }) => `<li data-state="${state}"><span class="sr">${TASK_WORDS[state]}: </span>${esc(text)}${note && `<small>${esc(note)}</small>`}${tx ? `<small>${txLink(tx, text)}</small>` : ''}</li>`).join('')}</ol>`;
