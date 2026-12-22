// The parts of a room page that only show something: the secrecy, the members, the supply and what happened.
import { isBot, isOurs } from '../../../shared/addresses.js';
import { esc, percent } from '../../../shared/format.js';
import { isOver } from '../../../shared/status.js';
import { walletsToExpose } from '../../../shared/secrecy.js';
import { address, time, txLink } from '../ui/parts.js';
import { hasBots, onlyOursPlayed, tokens, wallets } from '../words.js';

const bigFirst = (a, b) => (BigInt(b.units) > BigInt(a.units) ? 1 : BigInt(b.units) < BigInt(a.units) ? -1 : 0);
/** Was still inside when the door shut, so the ballot was counted. */
export const wasCounted = (room, m) => m.left === null || (room.leaveUntil > 0 && m.left >= room.leaveUntil);

// ---- secrecy ----

/** One answer, and how many others it would take to be certain about one ballot. */
function exposure(answer, count, whose, isKnown) {
  const [said, others] = answer === 'yes' ? ['lock', 'no'] : ['no', 'lock'], [figure, text] = count === null
    ? ['All the others', `together would not be enough to be certain about ${whose} ballot.`]
    : [`${count} other wallets`, `or more would have to compare their ballots, and all of them must have said ${others}. Only then is it certain that ${whose} ballot said ${said}.`];
  return `<div><h3>${isKnown ? 'The answer was' : 'If the answer is'} ${answer}</h3><p class="figure">${figure}</p><p>${text}</p></div>`;
}

const OF_BOTS = `<p class="read"><b>In a practice room nine of the ten wallets are ours.</b> We do not keep their ballots. But somebody who runs nine wallets could, and could then sometimes work out yours. Vote here as if we could read it.</p>`;
const OF_US = '<p class="read"><b>Every wallet in this room was ours.</b> We played it as a test, so no ballot of a visitor was in it.</p>';
const whoCouldTell = (room, status) => (onlyOursPlayed(room, status) ? OF_US : hasBots(room) ? OF_BOTS : '');

export function secrecy(room, members, events, status, me) {
  const counted = members.filter((m) => wasCounted(room, m)), mine = counted.find((m) => m.wallet === me);
  const title = `<h2>How well ${mine ? 'is your ballot' : 'are ballots'} hidden?</h2>`;
  const isLate = status === 'NoAnswer' && events.some((e) => e.kind === 'counting'); // Zama may open it to everybody since then
  if (status === 'NotFull' || (status === 'NoAnswer' && !isLate)) return `${title}<p class="read">No answer was opened for this room, so nobody learned anything about any ballot.</p>`;
  if (status === 'Gathering' && BigInt(room.total) < BigInt(room.full)) {
    return `${title}<p class="read">Nobody can open a ballot. And while the room gathers there is no answer either, so there is nothing to learn from.</p>
<p class="read">When it is full, one answer comes out, and people know their own ballots. It takes the ballots of <b>at least three other wallets</b> to be certain about ${mine ? 'yours' : 'one'}. Two can never be enough, because one wallet brings at most a tenth of a full room. But one person can own three wallets. The numbers for this room stand here once it is full.</p>${hasBots(room) ? OF_BOTS : ''}`;
  }

  const one = mine ?? [...counted].sort(bigFirst)[0], others = counted.filter((m) => m !== one).map((m) => BigInt(m.units));
  const answers = { 0: ['yes', 'no'], 1: ['yes'], 2: ['no'] }[room.answer];
  return `${title}
<p class="read">${isLate ? 'The answer was not posted in time, so nobody is locked. But the count had started, so somebody may still read the yes or no from Zama, and people know their own ballots.' : `Nobody can open a ballot. But one answer ${room.answer ? 'came' : 'comes'} out, and people know their own ballots.`} ${mine ? 'This is what they could work out about yours.' : 'This is what they could work out about the wallet that brought the most. It is the easiest one.'}</p>
<div class="exposed">${answers.map((answer) => exposure(answer, walletsToExpose(others, BigInt(one.units), answer), mine ? 'your' : 'this', room.answer)).join('')}</div>
<p class="read">If some of them voted the other way, it takes more wallets. One person can own several wallets and do it alone.</p>${whoCouldTell(room, status)}
<p class="read muted">We compute this from the deposits, which everybody can see.</p>`;
}

// ---- members ----

const FEW = 10;
const MORE = (list, isWhole, name) => (isWhole || list.length > FEW ? `<p><button type="button" class="btn line small" data-more="${name}">${isWhole ? 'Show fewer' : `Show all ${list.length}`}</button></p>` : '');

const roleOf = (room, wallet, me) => [
  wallet === me && 'You', wallet === room.token.creator && "The token's creator", isBot(wallet) ? `Our bot${hasBots(room) ? ', ballot drawn by lot' : ''}` : isOurs(wallet) && 'Our own wallet',
].filter(Boolean).join('. ');

export function memberTable(room, members, me, isWhole) {
  const title = `<h2>Who ${isOver(room.status) ? 'was' : 'is'} in the room</h2>`;
  if (!members.length) return `${title}<p>${isOver(room.status) ? 'Nobody.' : 'Nobody yet.'}</p>`;
  const inside = members.filter((m) => m.left === null).sort((a, b) => (b.wallet === me) - (a.wallet === me) || bigFirst(a, b));
  const list = [...inside, ...members.filter((m) => m.left !== null)], shown = isWhole ? list : list.slice(0, FEW);
  return `${title}
<table class="people num"><caption class="sr">Wallets in this room</caption><thead><tr><th scope="col">Wallet</th><th scope="col" class="right">Brought</th><th scope="col">Came</th><th scope="col">Ballots</th></tr></thead><tbody>${shown.map((m) => `<tr${m.left === null ? '' : ' class="left"'}>
<th scope="row">${address(m.wallet, 'this wallet')}<small>${esc(roleOf(room, m.wallet, me))}</small></th>
<td class="right"><b>${esc(tokens(m.units))}</b><small>${esc(percent(m.units, room.full))} of a full room</small></td>
<td>${time(m.joinedAt)}${m.left === null ? '' : `<small>${wasCounted(room, m) ? 'Took out' : 'Left'} ${time(m.left)}</small>`}</td>
<td>${Number(m.ballots)}<span class="unit"> ballot${m.ballots === 1 ? '' : 's'} sent</span></td></tr>`).join('')}</tbody></table>
${MORE(list, isWhole, 'members')}<p class="muted read">That somebody sent a new ballot is public. What it says is not.</p>`;
}

/** What to say about the person that is pointed at, or about the whole picture. `atVote`: it shows who was there at the vote. */
export function aboutPerson(room, members, key, me, status, atVote) {
  if (!members) return `<p>${wallets(room.members)} in the room.</p>`;
  const inside = members.filter((m) => m.left === null), member = inside.find((m) => m.wallet === key);
  if (member) return `<p>${address(member.wallet, 'this wallet')}</p><p class="num"><b>${esc(tokens(member.units))} $${esc(room.token.symbol)}</b> <span class="muted">${esc(roleOf(room, member.wallet, me))}</span></p>`;
  if (isOver(status) && room.fullTotal) return `<p><b>${wallets(room.fullMembers)} went to the vote with ${esc(tokens(room.fullTotal))} $${esc(room.token.symbol)}.</b> ${inside.length || 'None'} of them ${inside.length === 1 ? 'is' : 'are'} still inside.${atVote ? ' The picture shows them at the moment of the vote.' : ''}</p>`;
  if (!inside.length) return '<p>The room is empty.</p>';
  return `<p>Every person is a wallet, drawn as large as what it brought. ${inside.some((m) => m.wallet === me) ? 'Yellow is you. ' : ''}${inside.some((m) => isBot(m.wallet)) ? 'Square heads are our bots. ' : ''}Point at one to see who it is.</p>`;
}

// ---- supply ----

const PLACES = [['inRoom', 'In this room'], ['otherRooms', 'In other rooms'], ['unsold', 'Not sold yet in the launch'], ['creator', "In the creator's wallet"], ['others', 'Everybody else']];

/** Where every token is. On the page of a token there is no "this room". */
export function supplyBar(split, token, { inRoom = true } = {}) {
  const supply = BigInt(token.supplyUnits), outside = BigInt(split.creator) + BigInt(split.others);
  const parts = PLACES.filter(([key]) => inRoom || key !== 'inRoom').map(([key, name]) => ({ key, name: !inRoom && key === 'otherRooms' ? 'In rooms' : name, units: BigInt(split[key]) }));
  return `<div class="supply-bar" aria-hidden="true">${parts.filter((p) => p.units > 0n).map((p) => `<i data-look="${p.key}" style="flex-grow:${Number((p.units * 100_000n) / supply)}"></i>`).join('')}</div>
<dl class="supply-list num">${parts.map((p) => `<div><dt><i data-look="${p.key}" aria-hidden="true"></i>${p.name}</dt><dd><b>${esc(percent(p.units, supply))}</b> <span>${esc(tokens(p.units))}</span></dd></div>`).join('')}</dl>
<p>Whoever is outside a room can sell at any time. Right now the creator and everybody else hold ${esc(percent(outside, supply))} of the supply outside.</p>`;
}
export const supply = (room, split) => `<h2>Where all the tokens are</h2>${supplyBar(split, room.token)}`;

// ---- what happened ----

const QUIET = ['opened', 'joined', 'ballot', 'left', 'takenOut'];
function sentence({ kind, at, wallet, units, data }, me, room) {
  const who = wallet === me ? 'You' : wallet && address(wallet, 'this wallet'), much = units && esc(tokens(units));
  const why = kind === 'reopened' && BigInt(data.total) >= BigInt(room.full) ? 'The creator left' : 'Below full again';
  return {
    opened: 'The room was opened', joined: `${who} brought ${much} with a sealed ballot`, ballot: `${who} sent a new sealed ballot`,
    full: 'The room is full. Last call', reopened: at < room.gatherEnd ? `${why}. The room gathers again` : `${why}, and the time to gather has ended. The room is over`, counting: 'The ballots are closed and added up',
    answered: data?.locked ? 'The answer: yes. Everybody is locked' : 'The answer: no. Nobody is locked',
    left: `${who} left with ${much}`, takenOut: `${who} took out ${much}`,
  }[kind];
}

export function timeline(room, events, me, isWhole) {
  const list = [...events].reverse(), isQuiet = (e) => QUIET.includes(e.kind), main = list.filter((e) => !isQuiet(e)).slice(0, FEW);
  // Ten wallets that take their tokens out must not push the answer off the page.
  const few = new Set([...main, ...list.filter(isQuiet).slice(0, FEW - main.length)]), shown = isWhole ? list : list.filter((e) => few.has(e));
  return `<h2>What happened</h2><ol class="events num">${shown.map((e) => `<li${isQuiet(e) ? '' : ' class="main"'}><p>${sentence(e, me, room)}</p><p class="muted">${time(e.at)} ${txLink(e.tx, 'of this event')}</p></li>`).join('')}</ol>
${MORE(list, isWhole, 'events')}`;
}
