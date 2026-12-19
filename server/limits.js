// What was handed out in the last 24 hours, so that nobody gets everything.
import { createHmac, randomBytes } from 'node:crypto';

const DAY = 86_400;

/** @param {object} store */
export function createLimits(store) {
  // Only in memory, because with it and a list of all IPv4 addresses the database would tell who was here. After a
  // restart every network starts again. The wallets and the totals stay.
  const salt = randomBytes(32);
  const since = () => Math.floor(Date.now() / 1000) - DAY;
  const who = (network) => createHmac('sha256', salt).update(network).digest('hex');

  return {
    total: (kind) => store.one('SELECT count(*) AS n FROM handouts WHERE kind = ? AND at > ?', kind, since()).n,
    ofNetwork: (kind, network) => store.one('SELECT count(*) AS n FROM handouts WHERE kind = ? AND network = ? AND at > ?', kind, who(network), since()).n,
    hadWallet: (kind, wallet) => Boolean(store.one('SELECT 1 FROM handouts WHERE kind = ? AND wallet = ? AND at > ?', kind, wallet, since())),

    /** Counts one handout before it is made. @returns {() => void} takes it back when nothing was given */
    add(kind, network, wallet = null) {
      const row = [since() + DAY, kind, who(network), wallet];
      store.run('INSERT INTO handouts VALUES (?, ?, ?, ?)', ...row);
      return () => store.run('DELETE FROM handouts WHERE rowid = (SELECT max(rowid) FROM handouts WHERE at = ? AND kind = ? AND network = ? AND wallet IS ?)', ...row);
    },

    /** Nothing about a visitor stays longer than needed, also when no other visitor comes. */
    forget: () => store.run('DELETE FROM handouts WHERE at <= ?', since()),
  };
}
