// What a room is doing right now, from its numbers and the clock. The same rules as Rooms.statusOf.

/** In the order of Rooms.Status. */
export const STATUS = ['None', 'Gathering', 'LastCall', 'Deciding', 'Counting', 'Locked', 'Unlocked', 'NotEnough', 'NotFull', 'NoAnswer'];
export const ANSWER = { none: 0, lock: 1, no: 2 };
export const LAST_CALL = 3_600, PRACTICE_LAST_CALL = 30; // seconds in which everybody can still leave a full room
const ANSWER_WINDOW = 86_400; // seconds for the one public answer to arrive

/** Everybody can take the whole deposit: the room ended, one way or the other. */
export const OVER = ['Unlocked', 'NotEnough', 'NotFull', 'NoAnswer'];
export const isOver = (status) => OVER.includes(status);
export const canLeave = (status) => status === 'Gathering' || status === 'LastCall' || isOver(status);
export const canVote = (status) => ['Gathering', 'LastCall', 'Deciding'].includes(status);

/** When the ballots become final, and when a locked room opens. Both null while the room is not full. */
export const decideAt = ({ leaveUntil, window }) => (leaveUntil ? leaveUntil + window : null);
export const unlockAt = (room) => (room.leaveUntil ? decideAt(room) + room.lock : null);
/** The last moment at which an answer counts. A missing answer never holds anybody longer than a lock would. */
const answerBy = (room) => decideAt(room) + (room.practice ? room.lock : ANSWER_WINDOW);

/**
 * @param {{gatherEnd: number, leaveUntil: number, window: number, lock: number, practice: boolean, answer: number}} room
 *   times in unix seconds, leaveUntil 0 while it is not full
 * @param {number} now unix seconds
 */
export function statusAt(room, now) {
  if (!room.leaveUntil) return now < room.gatherEnd ? 'Gathering' : 'NotFull';
  if (now < room.leaveUntil) return 'LastCall';
  if (now < decideAt(room)) return 'Deciding';
  if (room.answer === ANSWER.no) return 'NotEnough';
  if (room.answer === ANSWER.lock) return now < unlockAt(room) ? 'Locked' : 'Unlocked';
  return now < answerBy(room) ? 'Counting' : 'NoAnswer';
}

/** The second at which the status changes by itself, or null when nothing will change any more. */
export function nextChange(room, now) {
  switch (statusAt(room, now)) {
    case 'Gathering': return room.gatherEnd;
    case 'LastCall': return room.leaveUntil;
    case 'Deciding': return decideAt(room);
    case 'Counting': return answerBy(room);
    case 'Locked': return unlockAt(room);
    default: return null;
  }
}

/** The latest moment at which a deposit made now can come back, whatever happens. Show it before somebody joins. */
export function latestUnlock(room, now) {
  const filledLate = Math.max(now, room.gatherEnd) + (room.practice ? PRACTICE_LAST_CALL : LAST_CALL) + room.window + room.lock;
  // Until the last call is over somebody can leave, and the room fills a second time.
  return !room.leaveUntil || (now < room.leaveUntil && now < room.gatherEnd) ? filledLate : unlockAt(room);
}
