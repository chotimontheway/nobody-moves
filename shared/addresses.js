// Our addresses on the chain and the links to them. Free of viem, because a page that only shows something needs no more.
import book from '../deployments/97.json' with { type: 'json' };

export const CHAIN_ID = 97;
export const CHAIN_NAME = 'BNB Smart Chain Testnet';
/** No event of ours is older than this block. */
export const START_BLOCK = book.rooms.block;

export const ADDR = { rooms: book.rooms.address, market: book.market.address, token: book.token.address };

/** Our own wallets. Every page says so next to them. `bots` sit in practice rooms. */
export const OURS = book.ours;
export const isBot = (wallet) => OURS.bots.includes(wallet);
export const isOurs = (wallet) => isBot(wallet) || Object.values(OURS).includes(wallet);

const EXPLORER = 'https://testnet.bscscan.com';
export const txUrl = (hash) => `${EXPLORER}/tx/${hash}`;
export const addressUrl = (address) => `${EXPLORER}/address/${address}`;
export const tokenUrl = (address) => `${EXPLORER}/token/${address}`;
export const sourceUrl = (address) => `https://repo.sourcify.dev/97/${address}`;
