// Our server, from the browser. Every failure is an ApiError whose message can be shown as it is.
import { ADDR } from '../../../shared/addresses.js';

const BASE = import.meta.env.VITE_API_URL ?? '';

export class ApiError extends Error {
  /** @param {number} status 0 when there was no answer */
  constructor(message, status = 0) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

async function ask(path, { method = 'GET', body, patience = 10_000 } = {}) {
  let answer;
  try {
    answer = await fetch(`${BASE}/v1${path}`, {
      method,
      signal: AbortSignal.timeout(patience),
      ...(body && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiError('We cannot reach our server right now. Check your connection and try again.');
  }
  if (answer.status === 204) return null;
  const data = await answer.json().catch(() => null);
  if (answer.ok && data) {
    if (data.contract === ADDR.rooms) return data;
    throw new ApiError('Our server is being updated. Try again in a few minutes.'); // its room numbers belong to another contract
  }
  throw new ApiError(data?.error ?? 'Our server could not answer. Try again in a minute.', answer.status || 500);
}

const enc = encodeURIComponent;

export const api = {
  /** @param {{filter?: 'open'|'locked'|'over'|'all', token?: string, cursor?: string}} options */
  rooms: ({ filter = 'all', token = '', cursor = '' } = {}) => ask(`/rooms?${new URLSearchParams({ filter, ...(token && { token }), ...(cursor && { cursor }) })}`),
  /** The first of these lists that has rooms, so that a page is not empty while there is one to see. */
  async firstRooms() {
    for (const filter of ['open', 'locked', 'over']) {
      const answer = await api.rooms({ filter });
      if (answer.rooms.length) return { ...answer, filter };
    }
    return { rooms: [], next: null, filter: 'open' };
  },
  room: (id) => ask(`/rooms/${enc(id)}`),
  wallet: (address) => ask(`/wallets/${enc(address)}`),
  tokens: (query = '') => ask(`/tokens?q=${enc(query)}`),
  token: (address) => ask(`/tokens/${enc(address)}`),
  practice: () => ask('/practice'),
  practiceRoom: () => ask('/practice/room', { method: 'POST', body: {}, patience: 60_000 }),
  practiceKit: (wallet) => ask('/practice/kit', { method: 'POST', body: { wallet }, patience: 120_000 }),
  pushKey: () => ask('/push/key'),
  subscribe: (subscription, roomId) => ask('/push/subscribe', { method: 'POST', body: { subscription, roomId } }),
  unsubscribe: (subscription, roomId) => ask('/push/subscribe', { method: 'DELETE', body: { subscription, roomId } }),
};
