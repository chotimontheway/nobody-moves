// The public API, as docs/API.md says. Every refusal is { error: "a plain sentence" }. Request bodies are never logged.
import { createServer } from 'node:http';
import { isIPv6 } from 'node:net';
import { getAddress, isAddress } from 'viem';
import { ADDR } from '../shared/chain.js';
import { FILTERS } from './answers.js';
import { Refused, brief, log } from './rpc.js';
import { findToken } from './tokens.js';

const MAX_BODY = 4096;
const LIMITS = { GET: 300, POST: 30, CHAIN: 30 }; // requests a minute for one visitor. CHAIN: those that need a read of their own from the node
const CONTRACT = getAddress(ADDR.rooms);

/** Counts requests by visitor in steps of one minute. */
export function createLimiter(limits = LIMITS, now = Date.now) {
  let minute = 0, seen = new Map();
  return (visitor, kind) => {
    const current = Math.floor(now() / 60_000);
    if (current !== minute) [minute, seen] = [current, new Map()];
    const key = `${kind} ${visitor}`;
    seen.set(key, (seen.get(key) ?? 0) + 1);
    if (seen.get(key) > limits[kind]) throw new Refused(429, 'Too many requests. Wait a minute and try again.');
  };
}

/**
 * One IPv6 connection owns a whole /64 network, so all of it is one visitor. Many can get a /48 (three groups) for nothing,
 * so that is what the daily limits count.
 */
export function networkOf(address, groups = 4) {
  if (!isIPv6(address) || address.includes('.')) return address;
  const [left, right] = address.split('::').map((part) => part.split(':').filter(Boolean));
  const all = right ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right] : left;
  return all.slice(0, groups).map((group) => parseInt(group, 16).toString(16)).join(':');
}

async function readBody(req) {
  const parts = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > MAX_BODY) throw new Refused(413, 'This is more than we accept.');
    parts.push(part);
  }
  try {
    const body = JSON.parse(Buffer.concat(parts).toString('utf8'));
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch { /* the same answer as for a body that is not an object */ }
  throw new Refused(400, 'We could not read this request.');
}

function readAddress(text) {
  if (!isAddress(text, { strict: false })) throw new Refused(400, 'This is not a wallet or token address.');
  return getAddress(text);
}

const shown = ({ vault, createdBlock, ...token }) => token;

/**
 * @param {{store: object, client: import('viem').PublicClient, past: Function, answers: object, splitOf: Function, practice: object, push: object,
 *   health: {state: Function}, origins: string[], trustProxy: boolean, limit?: Function}} parts
 */
export function createApi({ store, client, past, answers, splitOf, practice, push, health, origins, trustProxy, limit = createLimiter() }) {
  function rooms(query) {
    const filter = query.get('filter') || 'open', cursor = query.get('cursor') || null, token = query.get('token');
    if (!FILTERS.includes(filter) || (cursor && !/^\d{1,15}\.\d{1,12}$/.test(cursor))) throw new Refused(400, 'We do not know this list.');
    return answers.list({ filter, token: token ? readAddress(token) : null, practice: query.get('practice') === '1', cursor: cursor?.split('.').map(Number) });
  }

  /** Counted like every other read from the node, but a visitor who is over the limit only misses this part. */
  const splitFor = (visitor, ...question) => splitOf(...question, () => {
    try { limit(visitor, 'CHAIN'); return true; } catch { return false; }
  });

  async function room(id, visitor) {
    const found = answers.room(Number(id));
    if (!found) throw new Refused(404, 'There is no room with this number.');
    return { ...found, split: await splitFor(visitor, answers.token(found.room.token.address), found.room) };
  }

  /** A token that has no room yet is looked up on the chain. null: not a plain OpenFour token. */
  async function lookUp(address, visitor) {
    limit(visitor, 'CHAIN');
    return findToken(client, past, address);
  }

  async function tokens(query, visitor) {
    const text = (query.get('q') ?? '').trim().replace(/^\$/, '').slice(0, 80), found = answers.tokens(text);
    if (!found.length && isAddress(text, { strict: false })) {
      const token = await lookUp(getAddress(text), visitor);
      if (token) found.push(shown(token));
    }
    return { now: store.head().time, tokens: found };
  }

  async function token(text, visitor) {
    const address = readAddress(text), found = answers.token(address) ?? await lookUp(address, visitor);
    if (!found) throw new Refused(404, 'This test version only knows plain tokens from our own copy of OpenFour.');
    const { now, rooms, record } = answers.tokenRooms(address);
    return { now, token: shown(found), split: await splitFor(visitor, found, null), rooms, record };
  }

  const routes = [
    ['GET', /^\/v1\/health$/, health.state],
    ['GET', /^\/v1\/rooms$/, ({ query }) => rooms(query)],
    ['GET', /^\/v1\/rooms\/(\d{1,12})$/, ({ part, visitor }) => room(part, visitor)],
    ['GET', /^\/v1\/wallets\/([^/]+)$/, ({ part }) => answers.wallet(readAddress(part))],
    ['GET', /^\/v1\/tokens$/, ({ query, visitor }) => tokens(query, visitor)],
    ['GET', /^\/v1\/tokens\/([^/]+)$/, ({ part, visitor }) => token(part, visitor)],
    ['GET', /^\/v1\/practice$/, async () => ({ now: store.head().time, ...await practice.state() })],
    ['POST', /^\/v1\/practice\/room$/, ({ site }) => practice.room(site)],
    ['POST', /^\/v1\/practice\/kit$/, ({ body, site }) => practice.kit(site, body.wallet)],
    ['GET', /^\/v1\/push\/key$/, () => ({ key: push.publicKey })],
    ['POST', /^\/v1\/push\/subscribe$/, ({ body, site }) => push.follow(body, site)],
    ['DELETE', /^\/v1\/push\/subscribe$/, ({ body }) => push.unfollow(body)],
  ];

  /**
   * A browser sends simple requests from any page and only hides the answer, so a hostile page could let its visitors use
   * up our test tokens. Pages say where they are from. JSON makes a browser ask first, and then it gets no permission.
   */
  function refuseForeign({ headers }) {
    if (headers.origin && !origins.includes(headers.origin)) throw new Refused(403, 'This only works on our own pages.');
    if (!/^application\/json\b/i.test(headers['content-type'] ?? '')) throw new Refused(415, 'We only read JSON.');
  }

  async function answer(req, address) {
    if (!URL.canParse(req.url, 'http://localhost')) throw new Refused(400, 'We could not read this address.');
    const { pathname, searchParams: query } = new URL(req.url, 'http://localhost');
    const path = routes.filter(([, pattern]) => pattern.test(pathname));
    const route = path.find(([method]) => method === req.method);
    if (!route) throw path.length ? new Refused(405, 'This address does not work that way.') : new Refused(404, 'There is nothing at this address.');
    const [method, pattern, handler] = route;
    let part;
    try { part = decodeURIComponent(pattern.exec(pathname)[1] ?? ''); } catch { throw new Refused(400, 'We could not read this address.'); }
    if (method !== 'GET') refuseForeign(req);
    const body = method === 'GET' ? null : await readBody(req);
    if (!store.head()) throw new Refused(503, 'We are still reading the chain. Try again in a minute.');
    const data = await handler({ part, query, body, visitor: networkOf(address), site: networkOf(address, 3) });
    return data && { contract: CONTRACT, ...data }; // room numbers mean nothing without their contract
  }

  /** Behind our own proxy the last entry is the visitor, as the proxy saw it. Everything before it can be invented. */
  const addressOf = (req) => (trustProxy && req.headers['x-forwarded-for']?.split(',').at(-1).trim()) || req.socket.remoteAddress;

  return createServer(async (req, res) => {
    const send = (status, data) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      res.end(data === undefined ? undefined : JSON.stringify(data));
    };
    res.setHeader('vary', 'origin');
    if (origins.includes(req.headers.origin)) {
      res.setHeader('access-control-allow-origin', req.headers.origin);
      res.setHeader('access-control-allow-methods', 'GET, POST, DELETE');
      res.setHeader('access-control-allow-headers', 'content-type');
      res.setHeader('access-control-max-age', '86400');
    }
    try {
      if (req.method === 'OPTIONS') return send(204);
      const address = addressOf(req);
      limit(networkOf(address), req.method === 'GET' ? 'GET' : 'POST');
      const data = await answer(req, address);
      send(data === undefined ? 204 : 200, data);
    } catch (error) {
      if (error instanceof Refused) {
        if (!req.complete) res.setHeader('connection', 'close'); // the rest of a refused body is not read
        return send(error.status, { error: error.message });
      }
      log(`${req.method} failed:`, brief(error));
      send(502, { error: 'We cannot reach the chain right now. Try again in a minute.' });
    }
  });
}
