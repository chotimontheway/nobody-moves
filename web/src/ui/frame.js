// The parts every page shares. vite.config.js writes them into the HTML files, so they need no script in the browser.
import { ADDR, addressUrl, sourceUrl } from '../../../shared/addresses.js';
import { drawPlan } from '../room-plan.js';
import { STEPS } from '../story.js';

const LINKS = [['/rooms', 'Rooms'], ['/open', 'Open a room'], ['/practice', 'Practice'], ['/how', 'How it works']];
const links = (path) => LINKS.map(([href, text]) => `<a href="${href}"${href === path ? ' aria-current="page"' : ''}>${text}</a>`).join('');

const HEAD = `<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="manifest" href="/manifest.webmanifest">
<meta name="theme-color" content="#ffd400">
<link rel="preload" href="/fonts/overpass.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/src/ui/tokens.css">
<link rel="stylesheet" href="/src/ui/site.css">
<link rel="stylesheet" href="/src/room-plan.css">`;

const header = (path) => `<a class="skip" href="#main">Skip to the content</a>
<header class="head wrap">
<a class="brand" href="/">Nobody Moves</a>
<nav aria-label="Main">${links(path)}</nav>
<button type="button" class="btn line small" data-wallet="menu" id="wallet-button">Connect wallet</button>
</header>`;

/** Our contract in full. It breaks in the middle, where it does not fit on one line. */
const ROOMS = `<span class="addr">${ADDR.rooms.slice(0, 21)}<wbr>${ADDR.rooms.slice(21)}</span>`;

const footer = () => `<footer class="foot"><div class="wrap">
<p><b>A test project on BNB Smart Chain Testnet.</b> The tokens have no value. Four.meme is not our partner; tokens here come from our own copy of OpenFour on the testnet.</p>
<p>The room contract: ${ROOMS} <span class="nowrap"><button type="button" class="link" data-copy="${ADDR.rooms}">Copy<span class="sr"> the address of the room contract</span></button> <a href="${addressUrl(ADDR.rooms)}" target="_blank" rel="noopener">BscScan</a> <a href="${sourceUrl(ADDR.rooms)}" target="_blank" rel="noopener">Source code</a></span></p>
<p>No fee, no reward, no owner, no pause, no upgrade.</p>
<p class="foot-links"><a href="/how#limits">What can still go wrong</a> <a href="/how#see">Who can see what</a> <a href="https://github.com/chotimontheway/nobody-moves" target="_blank" rel="noopener">Code on GitHub</a> <a href="/licences.txt">Licences</a></p>
</div></footer>
<p id="live" class="sr" role="status"></p>`;

/** The picture of a link to any page. */
const picture = (site) => (site ? `<meta property="og:image" content="${site}/share.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="A room full of people, seen from above, with warning tape across it that says Nobody Moves.">
<meta name="twitter:card" content="summary_large_image">` : '');

const step = (number) => drawPlan(STEPS[number], { width: 300, size: 'medium' });

/**
 * Fills the marks head, header, footer, picture, rooms, token, address and step:NUMBER, written as HTML comments, in a page.
 * @param {string} [site] the address of the website, when it is known
 */
export function frame(html, path, site) {
  const parts = {
    head: () => HEAD, header: () => header(path), footer, picture: () => picture(site), rooms: () => ADDR.rooms, token: () => ADDR.token, address: () => ROOMS, step,
  };
  return html.replace(/<!--(head|header|footer|picture|rooms|token|address|step)(?::(\w+))?-->/g, (_, part, arg) => parts[part](arg));
}
