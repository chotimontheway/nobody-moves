// Runs before the build on Vercel. Without the address of our server the site would go online half empty, so then it is not built at all.
import config from '../vercel.json' with { type: 'json' };

const { VITE_API_URL: url } = process.env;
const csp = config.headers[0].headers.find(({ key }) => key === 'Content-Security-Policy').value;
const missing = [
  !url && 'Set VITE_API_URL, the address of our server.',
  url && URL.parse(url)?.origin !== url && `Write ${url} like https://api.example.com, with nothing after the name.`,
  url && !csp.split(/[ ;]+/).includes(url) && `Add ${url} to connect-src in vercel.json.`,
].filter(Boolean);
if (missing.length) {
  console.error(missing.join('\n'));
  process.exit(1);
}
