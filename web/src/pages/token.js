import { $, chainNow, learnTime, put, startPage } from '../ui/dom.js';
import { api } from '../ui/api.js';
import { address, notice, roomRow, time } from '../ui/parts.js';
import { supplyBar } from '../room/sections.js';
import { isOurs } from '../../../shared/addresses.js';
import { esc, utcDay } from '../../../shared/format.js';
import { tokens } from '../words.js';

startPage();

const wanted = location.pathname.split('/')[2];
try {
  const { now, token, split, rooms, record } = await api.token(wanted);
  learnTime(now);
  const symbol = `$${esc(token.symbol)}`, openHere = `<a class="btn" href="/open?token=${esc(token.address)}">Open a room for ${symbol}</a>`;
  document.title = `$${token.symbol}: Nobody Moves`;
  put($('#title'), symbol);
  put($('#about'), `${esc(token.name)}${token.createdAt ? `, created ${time(token.createdAt, utcDay(token.createdAt))}` : ''}`);
  const line = (name, value) => `<div><dt>${name}</dt><dd>${value}</dd></div>`;
  put($('#record'), `<h2>Facts</h2><dl class="facts num">${[
    line('Address', address(token.address, 'the token', { token: true })), line('Creator', address(token.creator, 'the creator')), line('Supply', esc(tokens(token.supplyUnits))),
    ...[['Rooms opened', 'opened'], ['Went to the vote', 'filled'], ['Answered yes', 'locked'], ['Answered no', 'notEnough'], ['Lock kept to the end', 'kept']].map(([name, key]) => line(name, Number(record[key]))),
  ].join('')}</dl>${rooms.some((room) => isOurs(room.opener)) ? '<p class="muted">These numbers include rooms that we opened ourselves as a test.</p>' : ''}<div class="actions">${openHere}</div>`);
  put($('#supply'), split ? `<h2>Where all the tokens are</h2>${supplyBar(split, token, { inRoom: false })}` : '');
  put($('#rooms'), `<h2>Rooms of ${symbol}</h2>${rooms.length ? `<ul class="rooms">${rooms.map((room) => roomRow(room, chainNow())).join('')}</ul>` : '<p>There was no room for this token yet.</p>'}`);
} catch (error) {
  if (error.name !== 'ApiError') throw error;
  put($('#title'), error.status === 404 ? 'No such token here' : 'Token');
  put($('#about'), error.status === 404 ? 'This test version only knows plain tokens from our own copy of OpenFour. Tokens from the contracts of Four.meme do not work here yet.' : '');
  $('#token').hidden = true;
  if (error.status !== 404) $('#token').insertAdjacentHTML('beforebegin', notice({ kind: 'problem', title: 'We cannot read this token right now.', text: error.message }));
}
$('#token').removeAttribute('aria-busy');
