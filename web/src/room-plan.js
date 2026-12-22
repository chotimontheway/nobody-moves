// The room as a floor plan seen from above. `drawPlan` gives SVG text and works without a browser, `mountPlan` keeps a
// plan alive in a page. One pixel is one unit, so lines and letters have the same weight at every width.
import { esc } from '../../shared/format.js';
import { isBot } from '../../shared/addresses.js';
import { isOver } from '../../shared/status.js';
import { fullness } from './words.js';

/** More people than this are drawn as one counted group. */
const MOST = { large: 60, medium: 40, small: 24 };
const CROWD = 0.42; // how much of the floor the people of a full room stand on

/**
 * What the plan shows.
 * @typedef {object} Scene
 * @property {string} status a name of shared/status.js
 * @property {number} fill 0 to 1
 * @property {{key: string, share: number, turns: number, kind: ''|'me', bot: boolean, label: string}[]} people
 *   `share` of a full room, `turns` goes up with every new ballot, `key` 'creator' sits in the chair
 * @property {number} more people that are only counted, with `moreShare` together
 * @property {number} chair share of a full room that the creator's chair is made for, 0 without a chair
 * @property {{label: string, time: string}} sign words beside the door
 * @property {string} full the fill in words, "62%"
 * @property {boolean} [atVote] an empty room as it was at the vote, drawn faded
 */

const SIGNS = {
  Gathering: 'The door is open', LastCall: 'The door shuts in', Deciding: 'The door is shut', Counting: 'The door is shut', Locked: 'The door is shut',
  Unlocked: 'The door is open', NotEnough: 'The door is open', NotFull: 'The door is open', NoAnswer: 'The door is open',
};
const isOpen = (status) => status === 'Gathering' || status === 'LastCall' || isOver(status);
const ratio = (part, whole) => Number((BigInt(part) * 1_000_000n) / BigInt(whole)) / 1_000_000;

/**
 * @param {object} room a Room of docs/API.md
 * @param {object[]|null} members its Members, or null in a list, where only their number is known
 * @param {{status: string, me?: string, size?: string, time?: string, label?: (member: object) => string}} view
 * @returns {Scene}
 */
export function sceneOf(room, members, { status, me, size = 'large', time = '', label = () => '' }) {
  const share = (units) => ratio(units, room.full), limit = MOST[size];
  let people, more = 0, moreShare = 0;
  if (members) {
    const inside = members.filter((m) => m.left === null);
    let drawn = inside;
    if (inside.length > limit) {
      const isSpecial = (m) => m.wallet === me || m.wallet === room.token.creator;
      const chosen = new Set([...inside].sort((a, b) => isSpecial(b) - isSpecial(a) || (BigInt(b.units) > BigInt(a.units) ? 1 : -1)).slice(0, limit - 1));
      drawn = inside.filter((m) => chosen.has(m));
      const others = inside.filter((m) => !chosen.has(m));
      more = others.length;
      moreShare = share(others.reduce((sum, m) => sum + BigInt(m.units), 0n));
    }
    people = drawn.map((m) => ({
      key: m.wallet, share: share(m.units), turns: m.ballots, kind: m.wallet === me ? 'me' : '', bot: isBot(m.wallet),
      sits: m.wallet === room.token.creator, label: label(m),
    }));
  } else {
    const seated = BigInt(room.creatorUnits ?? 0), standing = room.members - (seated ? 1 : 0), drawn = Math.min(room.members, limit);
    const each = standing ? share(BigInt(room.total) - seated) / standing : 0;
    people = Array.from({ length: drawn }, (_, i) => {
      const sits = Boolean(seated) && i === 0;
      return { key: `p${room.id}-${i}`, share: sits ? share(seated) : each, turns: 1, kind: '', bot: false, sits, label: '' };
    });
    more = room.members - drawn;
    moreShare = each * more;
  }
  const sitting = people.find((p) => p.sits);
  return {
    status, fill: Math.min(1, share(room.total)), people, more, moreShare,
    chair: Math.max(BigInt(room.seat) > 0n ? share(room.seat) : 0, sitting?.share ?? 0),
    sign: { label: SIGNS[status], time },
    full: fullness(room),
  };
}

// ---- where everything is ----

const n = (value) => Math.round(value * 10) / 10;

/** Large plans have a measure on the left and words beside the door, the others only the room. */
function geometry(width, size) {
  const large = size === 'large', small = size === 'small', narrow = large && width < 560;
  const wall = large ? (narrow ? 8 : 12) : Math.max(4, Math.round(width / 38));
  const dim = large ? (narrow ? 28 : 42) : 0, right = large ? (narrow ? 14 : 24) : 0, top = large ? (narrow ? 6 : 10) : 0;
  const height = Math.round(width * (narrow ? 1.1 : 0.74));
  const door = Math.round(large ? Math.min(104, Math.max(62, width * 0.125)) : width * 0.17);
  const x = dim + wall, y = top + wall, w = width - x - wall - right, h = height - y - wall - door - 6;
  const cols = Math.round(w / (large ? (narrow ? 30 : 46) : small ? width / 13 : 26)), rows = Math.round(h / (w / cols));
  return {
    width, height, size, large, small, narrow, wall, door, x, y, w, h, cols, rows, tileW: w / cols, tileH: h / rows,
    doorX: x + w - door - (large ? (narrow ? 22 : 44) : door * 0.5), bottom: y + h + wall / 2,
  };
}

/** The same text gives the same numbers from 0 to 1, so a room looks the same after every reload. */
function dice(text) {
  let seed = 2166136261;
  for (const char of text) seed = Math.imul(seed ^ char.charCodeAt(0), 16777619);
  return () => {
    seed = Math.imul(seed ^ (seed >>> 15), 2246822507) + 0x6d2b79f5 | 0;
    return ((seed ^ (seed >>> 13)) >>> 0) / 4294967296;
  };
}

const radius = (geo, share) => Math.max(geo.large ? 7 : 3.5, Math.sqrt((Math.min(share, 0.16) * geo.w * geo.h * CROWD) / Math.PI));
const chairSpot = (geo, scene) => {
  if (!scene.chair) return null;
  const r = Math.max(geo.small ? 6 : 16, radius(geo, scene.chair));
  return { x: geo.w / 2, y: r * 1.25, r, a: 0 };
};

/** Finds a free place as far from the door as possible, so that the crowd grows along the filled tiles. */
function findSpot(geo, taken, key, wanted) {
  const roll = dice(key), gap = geo.small ? 1.5 : geo.large ? 5 : 3, doorX = geo.doorX - geo.x + geo.door / 2;
  let best = null;
  for (let r = wanted; ; r *= 0.9) {
    const edge = r + gap, step = Math.max(geo.small ? 3 : 5, r / 3);
    for (let y = edge; y <= geo.h - edge; y += step) {
      for (let x = edge; x <= geo.w - edge; x += step) {
        const cost = y + roll() * r;
        if (best && cost >= best.cost) continue;
        if (Math.hypot(x - doorX, y - geo.h) < geo.door * 0.45 + r) continue; // nobody stands in the doorway
        if (taken.some((other) => Math.hypot(x - other.x, y - other.y) < r + other.r + gap)) continue;
        best = { x, y, r, cost };
      }
    }
    if (best || r < 3) break;
  }
  const { x, y, r } = best ?? { x: geo.w * roll(), y: geo.h * roll() * 0.8, r: 3 };
  const toMiddle = (Math.atan2(x - geo.w / 2, geo.h * 0.55 - y) * 180) / Math.PI;
  return { x, y, r, a: toMiddle + (roll() - 0.5) * 50 };
}

function arrange(geo, scene) {
  const spots = new Map(), chair = chairSpot(geo, scene), taken = [];
  if (chair) taken.push({ ...chair, r: chair.r * 1.15 });
  const put = (key, spot) => { spots.set(key, spot); taken.push(spot); };
  if (scene.more) put('more', findSpot(geo, taken, 'more', Math.min(geo.h * 0.43, Math.max(geo.small ? 8 : 24, Math.sqrt((scene.moreShare * geo.w * geo.h * CROWD * 1.2) / Math.PI)))));
  for (const p of scene.people) {
    if (p.sits && chair) spots.set(p.key, { ...chair, r: Math.min(chair.r, radius(geo, p.share)) });
    else put(p.key, findSpot(geo, taken, p.key, radius(geo, p.share)));
  }
  return spots;
}

// ---- drawing ----

function person(p, { r, a }, small) {
  const k = (value) => n(value * r), roll = dice(p.key);
  const head = p.bot
    ? `<rect class="head" x="${k(-0.36)}" y="${k(-0.36)}" width="${k(0.72)}" height="${k(0.72)}"/>`
    : `<circle class="head" r="${k(0.4)}"/>`;
  const envelope = `<g class="env" style="transform-origin:0 ${k(0.8)}px;animation-delay:${n(-roll() * 9)}s"><rect x="${k(-0.46)}" y="${k(0.5)}" width="${k(0.92)}" height="${k(0.6)}"/>${r > 9 ? `<path d="M${k(-0.46)} ${k(0.5)}L0 ${k(0.86)}L${k(0.46)} ${k(0.5)}"/>` : ''}</g>`;
  const arms = `<path class="arms" stroke-width="${k(0.28)}" d="M${k(-0.82)} ${k(0.05)}Q${k(-0.84)} ${k(0.66)} ${k(-0.42)} ${k(0.78)}M${k(0.82)} ${k(0.05)}Q${k(0.84)} ${k(0.66)} ${k(0.42)} ${k(0.78)}"/>`;
  return `<g class="turn" transform="rotate(${n(a)})"><g class="sway" style="animation-delay:${n(-roll() * 8)}s;animation-duration:${n(5 + roll() * 4)}s"><g transform="translate(0 ${k(-0.3)})">
${small && r < 5 ? '' : arms}<rect class="body" x="${k(-1)}" y="${k(-0.42)}" width="${k(2)}" height="${k(0.84)}" rx="${k(0.42)}"/>${envelope}${head}</g></g></g>`;
}

const TONES = ['a', 'b', 'c'];
function personGroup(p, spot, geo, interactive) {
  const tone = TONES[Math.floor(dice(`${p.key}tone`)() * 3)];
  return `<g class="who ${p.kind || tone}" data-key="${esc(p.key)}" transform="translate(${n(geo.x + spot.x)} ${n(geo.y + spot.y)})"${interactive ? ` role="img" tabindex="-1" aria-label="${esc(p.label)}"` : ''}>${interactive ? `<circle class="ring" r="${n(spot.r + 4)}"/>` : ''}${person(p, spot, geo.small)}</g>`;
}

/** Everybody who does not get a figure of their own, as heads and a number. */
function moreGroup(count, spot, geo) {
  const roll = dice('heads'), heads = Math.min(count, geo.small ? 30 : 160), size = Math.min(geo.small ? 2.4 : 8, (spot.r * 0.72) / Math.sqrt(heads));
  const dots = Array.from({ length: heads }, (_, i) => { // the points of a sunflower: even, and never in a line
    const far = spot.r * Math.sqrt((i + 1) / heads) * 0.95, turn = i * 2.39996 + roll() * 0.2;
    return `<circle cx="${n(Math.cos(turn) * far)}" cy="${n(Math.sin(turn) * far)}" r="${n(size)}"/>`;
  }).join('');
  const font = Math.max(12, Math.min(22, spot.r * 0.42)), text = `+${count}`, wide = text.length * font * 0.62 + 8;
  return `<g class="more" transform="translate(${n(geo.x + spot.x)} ${n(geo.y + spot.y)})">${dots}${geo.small ? '' : `<rect x="${n(-wide / 2)}" y="${n(-font * 0.72)}" width="${n(wide)}" height="${n(font * 1.4)}"/><text y="${n(font * 0.34)}" font-size="${n(font)}">${text}</text>`}</g>`;
}

function floor(geo, fill) {
  const { x, y, w, h, cols, rows, tileW, tileH } = geo;
  const filled = fill > 0 ? Math.max(1, Math.floor(fill * cols * rows + 1e-6)) : 0, whole = Math.floor(filled / cols), rest = filled % cols;
  const lines = [...Array.from({ length: cols - 1 }, (_, i) => `M${n(x + (i + 1) * tileW)} ${y}v${n(h)}`), ...Array.from({ length: rows - 1 }, (_, i) => `M${x} ${n(y + (i + 1) * tileH)}h${n(w)}`)];
  const area = `${whole ? `M${x} ${y}h${n(w)}v${n(whole * tileH)}h${n(-w)}z` : ''}${rest ? `M${x} ${n(y + whole * tileH)}h${n(rest * tileW)}v${n(tileH)}h${n(-rest * tileW)}z` : ''}`;
  return `<rect class="empty" x="${x}" y="${y}" width="${n(w)}" height="${n(h)}"/><path class="filled" d="${area}"/><path class="lines" d="${lines.join('')}"/>`;
}

/** The measure beside the wall: how far the room is filled. */
function measure(geo, scene) {
  if (!geo.large) return '';
  const x = geo.narrow ? 20 : 30, end = n(geo.y + geo.h * scene.fill), font = geo.narrow ? 13 : 15;
  return `<path class="rail" d="M${x} ${geo.y}v${n(geo.h)}M${x - 5} ${n(geo.y + geo.h)}h10"/><path class="span" d="M${x - 6} ${geo.y}h12M${x} ${geo.y}V${end}M${x - 6} ${end}h12"/>
<text class="note" font-size="${font}" text-anchor="end" transform="translate(${x - 9} ${geo.y}) rotate(-90)">${scene.full} ${scene.atVote ? 'at the vote' : isOver(scene.status) ? 'still inside' : 'full'}</text>`;
}

function sign(geo, { label, time }) {
  if (!geo.large) return '';
  const x = geo.x - geo.wall, middle = geo.y + geo.h + geo.wall + geo.door / 2, big = geo.narrow ? 24 : 34;
  return time
    ? `<text class="note" x="${x}" y="${n(middle - big * 0.35)}" font-size="${geo.narrow ? 14 : 17}">${label}</text><text class="time" x="${x}" y="${n(middle + big * 0.75)}" font-size="${big}">${time}</text>`
    : `<text class="note" x="${x}" y="${n(middle - geo.door * 0.2)}" font-size="${geo.narrow ? 14 : 17}">${label}</text>`;
}

function chair(geo, scene) {
  const spot = chairSpot(geo, scene);
  if (!spot) return '';
  const { r } = spot, s = r * 0.95, isEmpty = !scene.people.some((p) => p.sits);
  return `<g class="chair" transform="translate(${n(geo.x + spot.x)} ${n(geo.y + spot.y)})"><rect x="${n(-s)}" y="${n(-s * 0.85)}" width="${n(2 * s)}" height="${n(1.9 * s)}" rx="${n(s * 0.12)}"/><rect class="back" x="${n(-s * 1.12)}" y="${n(-s * 1.12)}" width="${n(2.24 * s)}" height="${n(s * 0.3)}"/>${isEmpty && r > 30 ? `<text y="${n(s * 0.2)}" font-size="13">creator</text>` : ''}</g>`;
}

/** Slanted blocks between the words, as on the real thing. */
function stripes(from, wide, high) {
  const step = high * 0.42, count = Math.max(1, Math.round(wide / step / 2));
  return Array.from({ length: count }, (_, i) => `M${n(from + i * step * 2)} ${n(high / 2)}l${n(high * 0.45)} ${n(-high)}h${n(step)}l${n(-high * 0.45)} ${n(high)}z`).join('');
}

const PHRASE = 'NOBODY MOVES', PHRASE_WIDTH = 7.62; // of the font size, at the heaviest weight

/**
 * A strip of warning tape around (0, 0).
 * @param {number} length
 * @param {number} high
 * @param {{words?: boolean}} options without words it is only striped
 */
export function tape(length, high, { words = true } = {}) {
  const half = length / 2, edge = high * 0.5, tooth = high / 8;
  const teeth = (x, way) => Array.from({ length: 8 }, (_, i) => `L${n(x + (i % 2 ? 0 : way * tooth * 0.8))} ${n(way * (-edge + (i + 1) * tooth))}`).join('');
  const shape = `M${n(-half)} ${-n(edge)}H${n(half)}${teeth(half, 1)}H${n(-half)}${teeth(-half, -1)}z`;
  const font = high * 0.66, wide = PHRASE_WIDTH * font, block = high * 1.3, gap = high * 0.42, pitch = wide + block + 2 * gap;
  let text = '', marks = '';
  if (words) {
    for (let i = -Math.ceil(half / pitch); i <= Math.ceil(half / pitch); i++) {
      text += `<text x="${n(i * pitch)}" y="${n(font * 0.355)}" font-size="${n(font)}" textLength="${n(wide)}">${PHRASE}</text>`;
      marks += stripes(i * pitch + wide / 2 + gap, block, high);
    }
  } else marks = stripes(-half, length, high);
  return `<path class="strip" d="${shape}"/><svg x="${n(-half + 1)}" y="${n(-edge)}" width="${n(length - 2)}" height="${n(high)}" viewBox="${n(-half + 1)} ${n(-edge)} ${n(length - 2)} ${n(high)}"><path class="stripes" d="${marks}"/>${text}</svg>`;
}

function tapes(geo) {
  const cx = geo.x + geo.w / 2, cy = geo.y + geo.h * 0.5, tilt = geo.narrow ? -14 : -9, turn = Math.cos((tilt * Math.PI) / 180);
  const high = geo.large ? Math.max(44, Math.min(78, geo.width * 0.092)) : geo.width * 0.13, reach = geo.large ? (geo.narrow ? 16 : 26) : -2;
  const length = (geo.w + 2 * geo.wall + reach) / turn;
  return `<g class="tape" transform="translate(${n(cx)} ${n(cy)}) rotate(${tilt})"><g class="pull">${tape(length, high, { words: !geo.small || geo.width > 150 })}</g></g>
<g class="tape" transform="translate(${n(geo.doorX + geo.door / 2)} ${n(geo.bottom)}) rotate(5)"><g class="pull late">${tape(geo.door * 1.3, high * 0.34, { words: false })}</g></g>`;
}

function inside(scene, geo, spots, interactive) {
  const { wall, x, y, w, h, door, doorX, bottom } = geo, half = wall / 2, hinge = doorX + door;
  return `<g class="floor">${floor(geo, scene.fill)}</g><g class="seat">${chair(geo, scene)}</g>
<g class="people">${scene.more ? moreGroup(scene.more, spots.get('more'), geo) : ''}${scene.people.map((p) => personGroup(p, spots.get(p.key), geo, interactive)).join('')}</g>
<path class="arc" d="M${n(doorX)} ${n(bottom)}A${door} ${door} 0 0 0 ${n(hinge)} ${n(bottom + door)}"/>
<path class="walls" stroke-width="${wall}" d="M${n(hinge)} ${n(bottom)}H${n(x + w + half)}V${n(y - half)}H${n(x - half)}V${n(bottom)}H${n(doorX)}"/>
<g class="leaf" style="transform-origin:${n(hinge)}px ${n(bottom)}px"><rect x="${n(doorX)}" y="${n(bottom - wall * 0.25)}" width="${door}" height="${n(wall * 0.5)}"/></g>
<g class="measure">${measure(geo, scene)}</g><g class="sign">${sign(geo, scene.sign)}</g>${tapes(geo)}`;
}

const open = (geo, scene, role) => `<svg class="plan" data-size="${geo.size}" data-status="${scene.status}" data-door="${isOpen(scene.status) ? 'open' : 'shut'}"${scene.atVote ? ' data-vote' : ''} viewBox="0 0 ${geo.width} ${geo.height}" width="${geo.width}" height="${geo.height}" ${role}>`;

/** The plan as SVG text, without any motion. `label` describes it, leave it out when the text beside it says the same. */
export function drawPlan(scene, { width = 720, size = 'large', label = '' } = {}) {
  const geo = geometry(width, size);
  return `${open(geo, scene, label ? `role="img" aria-label="${esc(label)}"` : 'aria-hidden="true"')}${inside(scene, geo, arrange(geo, scene), false)}</svg>`;
}

// ---- alive ----

const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * A plan in a page. It follows the width of its box and walks people in and out when the scene changes.
 * @param {HTMLElement} box an empty element with the class `plan-box`
 * @param {Scene} scene
 * @param {{size?: string, label?: string, onPoint?: (key: string|null) => void}} options
 *   `onPoint` makes every person reachable by mouse, finger and arrow keys, and gets the one that is pointed at
 */
export function mountPlan(box, scene, { size = 'large', label = '', onPoint } = {}) {
  let geo, spots, svg, chosen = null;

  function draw() {
    geo = geometry(Math.round(box.clientWidth), size);
    spots = arrange(geo, scene);
    box.innerHTML = `${open(geo, scene, `data-live role="group" aria-label="${esc(label)}"`)}${inside(scene, geo, spots, Boolean(onPoint))}</svg>`;
    svg = box.firstElementChild;
    if (onPoint) keepTabStop();
  }

  const find = (key) => svg.querySelector(`.who[data-key="${CSS.escape(key)}"]:not(.gone)`);
  const at = (x, y) => `translate(${n(x)}px, ${n(y)}px)`;
  const doorway = () => ({ x: geo.doorX + geo.door / 2, y: geo.bottom });
  const facing = (from, to) => (Math.atan2(from.x - to.x, to.y - from.y) * 180) / Math.PI;

  /** Through the door, never through a wall. */
  function walk(el, spot, isComing, delay) {
    const place = { x: geo.x + spot.x, y: geo.y + spot.y }, gate = doorway(), outside = { x: gate.x, y: geo.height - spot.r };
    const inner = { x: gate.x, y: gate.y - spot.r * 1.2 }, way = isComing ? [outside, inner, place] : [place, inner, outside];
    const lengths = [Math.hypot(way[1].x - way[0].x, way[1].y - way[0].y), Math.hypot(way[2].x - way[1].x, way[2].y - way[1].y)];
    const offset = lengths[0] / (lengths[0] + lengths[1] || 1), timing = { duration: 500 + (lengths[0] + lengths[1]) * 2.1, delay, fill: 'backwards', easing: 'linear' };
    const first = facing(way[0], way[1]), second = first + turnTo(first, facing(way[1], way[2])), last = second + turnTo(second, spot.a), edge = Math.min(0.9, offset + 0.08);
    const steps = isComing ? [[first, 0], [first, offset], [second, edge], [second, 0.9], [last, 1]] : [[spot.a, 0], [first, 0.1], [first, Math.max(0.1, offset)], [second, Math.max(0.12, edge)], [second, 1]];
    // The drawing ends in front of the door. People appear and disappear there, so nobody is cut in two by its edge.
    if (isComing) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, delay, fill: 'backwards' });
    else el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200, delay: delay + timing.duration - 200, fill: 'forwards' });
    el.querySelector('.turn').animate(steps.map(([a, o]) => ({ transform: `rotate(${n(a)}deg)`, offset: o })), timing);
    return el.animate([{ transform: at(way[0].x, way[0].y), offset: 0 }, { transform: at(way[1].x, way[1].y), offset }, { transform: at(way[2].x, way[2].y), offset: 1 }], timing);
  }
  const turnTo = (from, to) => ((((to - from) % 360) + 540) % 360) - 180;

  function update(next) {
    const before = scene;
    scene = next;
    if (!svg) return;
    const quiet = calm() || document.hidden || !box.clientWidth;
    svg.dataset.status = next.status;
    svg.dataset.door = isOpen(next.status) ? 'open' : 'shut';
    if (before.fill !== next.fill) svg.querySelector('.floor').innerHTML = floor(geo, next.fill);
    if (before.full !== next.full || isOver(before.status) !== isOver(next.status)) svg.querySelector('.measure').innerHTML = measure(geo, next);
    if (before.sign.label !== next.sign.label || Boolean(before.sign.time) !== Boolean(next.sign.time)) svg.querySelector('.sign').innerHTML = sign(geo, next.sign);
    else if (before.sign.time !== next.sign.time) svg.querySelector('.sign .time').textContent = next.sign.time;

    const old = new Map(before.people.map((p) => [p.key, p])), now = new Map(next.people.map((p) => [p.key, p]));
    if (before.more !== next.more || before.chair !== next.chair) { draw(); return; }
    const people = svg.querySelector('.people');
    let queue = 0;
    for (const p of before.people) {
      if (now.has(p.key)) continue;
      const el = find(p.key), spot = spots.get(p.key);
      spots.delete(p.key);
      if (quiet) { el.remove(); continue; }
      el.classList.add('gone');
      const leaving = walk(el, spot, false, queue++ * 220);
      leaving.onfinish = () => el.remove();
    }
    queue = 0;
    const seat = chairSpot(geo, next);
    for (const p of next.people) {
      const was = old.get(p.key);
      if (was && was.share === p.share && was.kind === p.kind && was.label === p.label) {
        if (was.turns !== p.turns && !quiet) find(p.key).querySelector('.env').animate([{ transform: 'rotate(0)' }, { transform: 'rotate(180deg)' }, { transform: 'rotate(360deg)' }], { duration: 1100, easing: 'ease-in-out' });
        continue;
      }
      if (was) { // brought more, so the figure grows where it stands
        const spot = spots.get(p.key);
        spot.r = Math.max(spot.r, Math.min(radius(geo, p.share), room(spot, p.key)));
        find(p.key).outerHTML = personGroup(p, spot, geo, Boolean(onPoint));
        continue;
      }
      const taken = [...spots.values(), ...(seat ? [{ ...seat, r: seat.r * 1.15 }] : [])];
      const spot = p.sits && seat ? { ...seat } : findSpot(geo, taken, p.key, radius(geo, p.share));
      spots.set(p.key, spot);
      people.insertAdjacentHTML('beforeend', personGroup(p, spot, geo, Boolean(onPoint)));
      if (!quiet) walk(people.lastElementChild, spot, true, Math.min(queue++ * 260, 2600));
    }
    if (onPoint) keepTabStop();
  }

  /** How far a figure can grow before it touches a neighbour or a wall. */
  const room = (spot, key) => Math.min(spot.x - 4, spot.y - 4, geo.w - spot.x - 4, geo.h - spot.y - 4,
    ...[...spots].filter(([other]) => other !== key).map(([, o]) => Math.hypot(o.x - spot.x, o.y - spot.y) - o.r - 4));

  // One person is in the tab order. The arrow keys go on to the next one.
  const all = () => [...svg.querySelectorAll('.who:not(.gone)')];
  function keepTabStop() {
    const stop = (chosen && find(chosen)) ?? all()[0];
    for (const el of all()) el.tabIndex = el === stop ? 0 : -1;
    if (chosen) find(chosen)?.classList.add('chosen');
  }
  function point(key) {
    if (key === chosen) return;
    svg.querySelector('.chosen')?.classList.remove('chosen');
    chosen = key;
    keepTabStop();
    onPoint(key);
  }
  if (onPoint) {
    const keyAt = (event) => event.target.closest?.('.who')?.dataset.key ?? null;
    box.addEventListener('pointerover', (event) => { const key = keyAt(event); if (key) point(key); });
    box.addEventListener('focusin', (event) => { const key = keyAt(event); if (key) point(key); });
    box.addEventListener('click', (event) => { const key = keyAt(event); if (key) point(key); });
    box.addEventListener('keydown', (event) => {
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
      if (!step || !keyAt(event)) return;
      event.preventDefault();
      const list = all(), at = list.findIndex((el) => el.dataset.key === keyAt(event));
      list[(at + step + list.length) % list.length].focus();
    });
  }

  new ResizeObserver(() => { if (box.clientWidth && Math.round(box.clientWidth) !== geo?.width) draw(); }).observe(box);
  draw();
  return { update };
}
