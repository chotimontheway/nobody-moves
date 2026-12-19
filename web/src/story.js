// The whole story with ten invented people, for the pictures on the home page. Free of the browser.

const SHARES = [0.1, 0.07, 0.1, 0.1, 0.09, 0.1, 0.1, 0.08, 0.1, 0.1, 0.06];
const people = SHARES.map((share, i) => ({ key: `story-${i}`, share, turns: 1, kind: i === 6 ? 'me' : '', bot: false, label: '' }));
const SIGNS = { Gathering: ['The door is open'], LastCall: ['The door shuts in', '59m 00s'], Deciding: ['The door is shut'], Counting: ['The door is shut'], Locked: ['The door is shut'], NotEnough: ['The door is open'] };

/** The room with the first `count` people in it. */
export function storyScene(status, count = people.length) {
  const inside = people.slice(0, count), fill = Math.min(1, inside.reduce((sum, p) => sum + p.share, 0)), [label, time = ''] = SIGNS[status];
  return { status, fill, people: inside, more: 0, moreShare: 0, chair: 0, sign: { label, time }, full: `${Math.floor(fill * 100 + 1e-6)}%` };
}

/** The pictures of "how it works", see frame.js. */
export const STEPS = { 0: storyScene('NotEnough', 0), 1: storyScene('Gathering', 5), 2: storyScene('LastCall'), 3: storyScene('Counting'), 4: storyScene('Locked') };

/** What happens, what to say, and how long to wait before the next one, in milliseconds. */
export const BEATS = {
  start: [
    ...[6, 7, 8, 9, 10].map((count) => ({
      scene: storyScene('Gathering', count), wait: count === 6 || count === 10 ? 1000 : 450,
      say: 'People who hold the same token walk in and leave it here. Each brings a sealed ballot: lock, or no.',
    })),
    { scene: storyScene('LastCall'), say: 'The room is full. Last call: for one hour everybody can still change their mind and leave.', wait: 2600 },
    { scene: storyScene('Deciding'), say: 'The door is shut. Ballots can still be changed, and nobody can read them.', wait: 2300 },
    { scene: storyScene('Counting'), say: 'One question is opened, nothing else: did two thirds of the tokens say lock?', wait: 2000 },
  ],
  yes: [{ scene: storyScene('Locked'), say: 'Yes. Everybody stays until the same moment, also those who said no.', wait: 0 }],
  no: [
    { scene: storyScene('NotEnough'), say: 'No. Everybody takes everything back, and nobody learns who wanted what.', wait: 1600 },
    { scene: storyScene('NotEnough', 0), say: 'No. Everybody takes everything back, and nobody learns who wanted what.', wait: 0 },
  ],
};
