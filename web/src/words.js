// What a room is doing, in words. Used by lists and by the page of the room. Free of the browser.
import { OURS } from '../../shared/addresses.js';
import { amount, words } from '../../shared/format.js';
import { decideAt, isOver, latestUnlock, unlockAt } from '../../shared/status.js';

const THOUSAND = 1_000_000_000n;
/** An amount without decimals that nobody needs: "15,000,000", "12.5". */
export const tokens = (units, { up = false } = {}) => amount(units, { digits: BigInt(units) >= THOUSAND ? 0 : 2, up });

/** A length that somebody chose: "7 days", "12 hours", "90 seconds". */
export const length = (seconds) => (seconds < 120 ? `${seconds} seconds` : words(seconds));
/** "62%", and 100% only when it is full. */
export function fullness({ total, full }) {
  const part = (BigInt(total) * 100n) / BigInt(full);
  return part === 0n && BigInt(total) > 0n ? 'under 1%' : `${part > 100n ? 100n : part}%`;
}
export const creatorMissing = (room) => BigInt(room.seat) > 0n && BigInt(room.creatorUnits ?? 0) < BigInt(room.seat);
export const wallets = (count) => `${Number(count)} wallet${count === 1 ? '' : 's'}`;

/** Our bots only walk into the practice rooms that our server opened. Without our server the opener is not known. */
export const hasBots = ({ practice, opener }) => practice && (!opener || opener === OURS.host);
/** Nobody else can join any more when the room is full, except for a creator who is missing. */
export const canJoin = (room, status, wallet) => status === 'Gathering' && (BigInt(room.total) < BigInt(room.full) || wallet === room.token.creator);
/** A finished practice room that nobody but us played. Before the end that only means that the visitor is not there yet. */
export const onlyOursPlayed = (room, status) => Boolean(room.practice && isOver(status) && room.fullTotal && room.onlyOurs);
/** What becomes of a room that somebody leaves in the last call, when it is not full any more. */
export const belowFull = (room, now) => (now < room.gatherEnd ? 'it gathers again' : 'it is over, because the time to gather has ended');

/** For a row in a list: { now, when }. Times are said as how long it is, so that no time zone matters. */
export function inShort(room, status, now) {
  const at = (seconds) => (seconds > now ? `in ${words(seconds - now)}` : `${words(now - seconds)} ago`);
  switch (status) {
    case 'Gathering': return { now: BigInt(room.total) >= BigInt(room.full) ? 'Full, waiting for the creator' : `Gathering, ${fullness(room)} full`, when: `Gathering ends ${at(room.gatherEnd)}` };
    case 'LastCall': return { now: 'Last call', when: `The door shuts ${at(room.leaveUntil)}` };
    case 'Deciding': return { now: 'Window, the door is shut', when: `Ballots close ${at(decideAt(room))}` };
    case 'Counting': return { now: 'Opening the answer', when: `Ballots closed ${at(decideAt(room))}` };
    case 'Locked': return { now: 'Nobody moves', when: `The lock ends ${at(unlockAt(room))}` };
    case 'Unlocked': return { now: 'The lock was kept', when: `It ended ${at(unlockAt(room))}` };
    case 'NotEnough': return { now: 'The answer was no', when: `Answered ${at(room.answeredAt ?? decideAt(room))}` };
    case 'NotFull': return { now: 'It did not fill', when: `It ended ${at(room.gatherEnd)}` };
    default: return { now: 'No answer came', when: `Ballots closed ${at(decideAt(room))}` };
  }
}

/** The terms in one line: "Window 12 hours, lock 7 days". */
export const terms = (room) => `Window ${length(room.window)}, lock ${length(room.lock)}${BigInt(room.seat) > 0n ? ', creator must join' : ''}`;

/**
 * The page of the room: one large line, what it means, and the clock.
 * `clock` is { label, at }: what happens next and when. A locked room counts slowly, see `calm`.
 */
export function atLength(room, status, now) {
  const lock = length(room.lock), two = 'at least two thirds of the tokens in the room', isEmpty = BigInt(room.total) === 0n;
  switch (status) {
    case 'Gathering':
      if (BigInt(room.total) >= BigInt(room.full) && creatorMissing(room)) {
        return { line: 'Full, but the creator is missing.', text: `This room has a seat for the token's creator. It cannot go on before the creator brings ${tokens(room.seat, { up: true })} $${room.token.symbol}. Until then everybody can leave.`, clock: { label: 'Gathering ends in', at: room.gatherEnd } };
      }
      return { line: `Gathering, ${fullness(room)} full.`, text: `The room fills at ${tokens(room.full, { up: true })} $${room.token.symbol}. Until then, and for ${room.practice ? '30 seconds' : 'one hour'} after, everybody can leave at any time.`, clock: { label: 'Gathering ends in', at: room.gatherEnd } };
    case 'LastCall': return { line: 'Last call. The door is still open.', text: `The room is full. Whoever wants to leave must do it now. If that takes the room below full${BigInt(room.seat) > 0n ? ', or if the creator leaves' : ''}, ${belowFull(room, now)}.`, clock: { label: 'The door shuts in', at: room.leaveUntil } };
    case 'Deciding': return { line: 'Window. The door is shut.', text: 'Nobody can take tokens out now, but ballots can change. Everybody in the room can still replace their sealed ballot as often as they like.', clock: { label: 'Ballots close in', at: decideAt(room) } };
    case 'Counting': return { line: 'Ballots are closed. One answer is being opened.', text: `Did ${two} say lock? Zama's network opens this one yes or no, and nothing else. It usually takes less than a minute.`, clock: null };
    case 'Locked': return { line: 'Yes. Nobody moves.', text: `Ballots for ${two} said lock. So everybody in this room is locked for ${lock}, also those who said no. Nobody knows who that was.`, clock: { label: 'The lock ends in', at: unlockAt(room), calm: true } };
    case 'Unlocked': return { line: 'The lock was kept to its end.', text: `For ${lock} no token left this room. ${isEmpty ? 'Everybody has taken everything out.' : 'Everybody can take everything out, whenever they like.'}`, clock: null };
    case 'NotEnough': return { line: 'No. Nobody is locked.', text: `Ballots for fewer than two thirds of the tokens said lock. ${isEmpty ? 'Everybody has taken everything out' : 'Everybody takes everything back'}, and no ballot is ever opened.`, clock: null };
    case 'NotFull': return { line: 'The room did not fill in time.', text: `Nothing was asked and nobody was locked. ${isEmpty ? 'The room is empty.' : 'Everybody can take everything back.'}`, clock: null };
    default: return { line: 'No answer came in time.', text: `Nobody posted the answer in time, so nobody is locked. ${isEmpty ? 'Everybody has taken everything out.' : 'Everybody can take everything back.'}`, clock: null };
  }
}

/**
 * What somebody must know about time before joining. The first two follow from the moment in which the room fills, so the
 * rule comes first. Their date `at` is only the latest one.
 * @returns {{what: string, rule?: string, at: number, note: string}[]}
 */
export function dates(room, now) {
  const leave = room.gatherEnd + (room.practice ? 30 : 3600);
  return [
    { what: 'You can leave until', rule: `${room.practice ? '30 seconds' : 'One hour'} after the room is full`, at: leave, note: 'It can be much sooner.' },
    { what: 'Ballots close', rule: `${length(room.window)} after that`, at: leave + room.window, note: `The answer usually follows within a minute, at most ${room.practice ? length(room.lock) : '24 hours'} later.` },
    { what: 'You have your tokens back by', at: latestUnlock(room, now), note: 'The latest moment, whatever happens.' },
  ];
}
