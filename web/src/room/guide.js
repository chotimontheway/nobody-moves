// The line above a practice room that says what happens now and why.
import { isBot, isOurs } from '../../../shared/addresses.js';
import { esc } from '../../../shared/format.js';
import { limitsOf } from '../../../shared/rules.js';
import { isOver } from '../../../shared/status.js';
import { put } from '../ui/dom.js';
import { hasBots, tokens } from '../words.js';

const STEPS = ['Come in', 'Last call', 'Window', 'Answer', 'Nobody moves', 'Take out'];
const stepOf = (status) => ({ Gathering: 0, LastCall: 1, Deciding: 2, Counting: 3, Locked: 4 })[status] ?? 5;

function text({ room, members }, status, isIn, me) {
  if (!hasBots(room)) {
    return isOurs(room.opener) ? 'This is a test run of ours, without a visitor. We set the ballots of all ten wallets ourselves.'
      : 'Somebody opened this practice room without our site, so our bots do not walk in.';
  }
  const bots = members ? members.filter((m) => m.left === null && isBot(m.wallet)).length : room.members - Number(isIn); // without our server there is no list
  const missing = BigInt(room.full) - BigInt(room.total);
  switch (status) {
    case 'Gathering':
      if (isIn) return bots < 9 ? `You are in. Our bots are still walking in, ${bots} of 9 so far.` : `The room still needs ${tokens(missing, { up: true })} tokens. Press Bring more, then Max.`;
      return bots < 9
        ? `Our bots are walking in, ${bots} of 9 so far, each with a sealed ballot drawn by lot. You can already bring yours.`
        : 'Nine of our bots are in, each with a sealed ballot drawn by lot. One place is free. Whoever comes first takes it: press Max, choose, and send.';
    case 'LastCall': return 'The room is full. For 30 seconds everybody can still walk out, in a real room for one hour. Just wait.';
    case 'Deciding': return 'Nobody can leave now, but for 90 seconds ballots can change. Try it with the button below: the others only see that you sent a new one. In a real room this takes 1 to 24 hours.';
    case 'Counting': return 'The sealed ballots are added up without opening any. Then one question is opened: is it two thirds or more?';
    case 'Locked': return 'It was a yes. For five minutes nobody can move: not the bots, not you, not us. The contract would refuse it. In a real room this takes 1 to 7 days.';
    case 'NotEnough': return `The bots draw their ballots by lot, lock more often than no, and this time too few said lock. Nobody is locked. ${isIn || members?.some((m) => m.wallet === me) ? 'You know your own ballot, and still you cannot tell which of the bots said no.' : 'The answer does not tell which wallets said no.'}`;
    case 'Unlocked': return `The five minutes are over. The bots take their tokens out${isIn ? ', and you can too' : ''}. That was the whole thing.`;
    default: return 'This practice room is over. Take your tokens out if you have some here, and start a new one.';
  }
}

/** What a visitor with only a practice kit has to know about real rooms. */
const real = ({ token }) => `<p class="muted">A real room takes at least ${tokens(limitsOf(token.supplyUnits, { goalBps: 500 }).least)} $${esc(token.symbol)} from each wallet. That is more than a practice kit has.</p>
<div class="actions"><a class="btn small" href="/practice">Practice again</a><a class="btn line small" href="/rooms">See the real rooms</a></div>`;

/**
 * @param {bigint|null} units what this wallet has in the room, from the chain, so it is newer than the list
 * @param {string} rest what the clock of the page shows. A phone has it beside the name of the step, always in sight
 */
export function guide(el, data, status, me, units, rest) {
  if (!data.room.practice) return;
  const now = stepOf(status); // a room that ended without a yes never came to "Nobody moves"
  const isIn = units === null || units === undefined ? Boolean(data.members?.some((m) => m.wallet === me && m.left === null)) : units > 0n;
  put(el, `<p class="guide-now"><b>${now + 1} of 6: ${STEPS[now]}</b><span class="num"></span></p>
<ol>${STEPS.map((name, i) => `<li${i === now ? ' aria-current="step"' : i < now && !(i === 4 && status !== 'Unlocked') ? ' class="done"' : ''}>${name}</li>`).join('')}</ol>
<div class="guide-say"><p>${text(data, status, isIn, me)}</p>${isOver(status) && !isIn ? real(data.room) : ''}</div>`);
  const clock = el.querySelector('.guide-now span'), left = status === 'Gathering' ? '' : rest;
  if (clock.textContent !== left) clock.textContent = left;
  el.classList.toggle('is-over', isOver(status));
  el.hidden = false;
}
