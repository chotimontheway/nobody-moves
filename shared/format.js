// Numbers, durations and dates in plain English. Every amount is a BigInt, every time is unix seconds.

const DECIMALS = 6; // a unit in the contract is a millionth of a token

/** Division that rounds up. */
export const ceilDiv = (a, b) => (a + b - 1n) / b;

const trimZeros = (fraction) => fraction.replace(/0+$/, '');
const group = (digits) => digits.replace(/\B(?=(\d{3})+$)/g, ',');

/** 1000000500000n -> "1,000,000.5". `digits` limits the decimals: cut off, or rounded up with `up`. */
export function amount(units, { digits = DECIMALS, up = false } = {}) {
  const step = 10n ** BigInt(DECIMALS - digits);
  const value = (BigInt(units) + (up ? step - 1n : 0n)) / step;
  const text = value.toString().padStart(digits + 1, '0');
  const whole = text.slice(0, text.length - digits), fraction = trimZeros(text.slice(text.length - digits));
  return group(whole) + (fraction && `.${fraction}`);
}

/** Typed text to units, or null when it is not a clear number: "1,000.5" -> 1000500000n, "1,5" -> null. */
export function parseAmount(text) {
  const match = /^(\d+|\d{1,3}(?:,\d{3})+)?(?:\.(\d{0,6}))?$/.exec(text.trim());
  if (!match || !(match[1] || match[2])) return null;
  return BigInt((match[1] ?? '0').replaceAll(',', '') + (match[2] ?? '').padEnd(DECIMALS, '0'));
}

/** Share of the supply: "0.1%". Rounded down, or up for an upper limit, so "at least" and "at most" stay true. */
export function percent(units, supplyUnits, { up = false } = {}) {
  const part = BigInt(units), supply = BigInt(supplyUnits);
  const digits = part * 10_000n >= supply ? 2 : 4; // more digits under 0.01%
  const value = (part * 100n * 10n ** BigInt(digits) + (up ? supply - 1n : 0n)) / supply;
  const text = value.toString().padStart(digits + 1, '0');
  const fraction = trimZeros(text.slice(-digits));
  return `${group(text.slice(0, -digits))}${fraction && `.${fraction}`}%`;
}

const UNITS = [['day', 86_400], ['hour', 3_600], ['minute', 60], ['second', 1]];
const counted = (n, unit) => `${n} ${unit}${n === 1 ? '' : 's'}`;

/** The two largest units in words: "5 days 14 hours", "31 minutes". Seconds only under a minute. */
export function words(seconds) {
  const left = Math.max(0, Math.floor(seconds));
  const first = UNITS.findIndex(([, size]) => left >= size);
  if (first === -1) return '0 seconds';
  const [unit, size] = UNITS[first], text = counted(Math.floor(left / size), unit);
  if (first > 1) return text;
  const [nextUnit, nextSize] = UNITS[first + 1], next = Math.floor((left % size) / nextSize);
  return next ? `${text} ${counted(next, nextUnit)}` : text;
}

/** The same as `words` for a countdown: "5d 14h", "4h 12m", and in the last hour "12m 05s". */
export function short(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  if (s >= 86_400) return `${Math.floor(s / 86_400)}d ${Math.floor((s % 86_400) / 3_600)}h`;
  if (s >= 3_600) return `${Math.floor(s / 3_600)}h ${Math.floor((s % 3_600) / 60)}m`;
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
}

const day = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });
const clock = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', hour: '2-digit', minute: '2-digit' });
const yearOf = (seconds) => new Date(seconds * 1000).getUTCFullYear();

/** "Dec 24, 2026" */
export const utcDay = (seconds) => `${day.format(seconds * 1000)}, ${yearOf(seconds)}`;

/** "Dec 24, 08:00 UTC", with the year when it is not the year of `nowSec`. */
export function utc(seconds, nowSec = Date.now() / 1000) {
  const date = yearOf(seconds) === yearOf(nowSec) ? day.format(seconds * 1000) : utcDay(seconds);
  return `${date}, ${clock.format(seconds * 1000)} UTC`;
}

/** "Dec 17 to Dec 24, 2026" */
export const utcSpan = (from, to) =>
  `${yearOf(from) === yearOf(to) ? day.format(from * 1000) : utcDay(from)} to ${utcDay(to)}`;

/** Makes any text safe inside HTML, SVG and their attributes. Token names come from strangers. */
export const esc = (text) => String(text).replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
