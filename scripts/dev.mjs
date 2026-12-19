// The whole site on http://127.0.0.1:5191 with the headers and rewrites of vercel.json. `npm run server` gives it /v1.
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createServer as createVite } from 'vite';

const ROOT = join(import.meta.dirname, '..');
const PORT = Number(process.env.PORT ?? 5191);

const config = JSON.parse(await readFile(join(ROOT, 'vercel.json'), 'utf8'));
const pattern = (source) => new RegExp(`^${source.replace(/\./g, '\\.').replace(/\(\\\.\*\)/g, '(.*)').replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`);
const headers = config.headers.map((rule) => ({ ...rule, match: pattern(rule.source) }));
const rewrites = config.rewrites.map((rule) => ({ ...rule, match: pattern(rule.source) }));

const isThere = (path) => existsSync(join(ROOT, 'web', path)) || existsSync(join(ROOT, `web/${path}.html`));

const http = createServer(async (req, res) => {
  const { pathname, search } = new URL(req.url, 'http://localhost');
  // Vite serves the source files that a build puts into /assets, so they get the headers of /assets, but no caching.
  const isSource = /^\/(@|src\/|node_modules\/)/.test(pathname);
  for (const rule of headers) {
    if (!rule.match.test(isSource ? '/assets/x' : pathname)) continue;
    for (const { key, value } of rule.headers) if (key !== 'Cache-Control') res.setHeader(key, value);
  }
  const rewrite = rewrites.find((rule) => rule.match.test(pathname));
  if (rewrite) req.url = rewrite.destination + search;
  else if (/^[/\w-]+$/.test(pathname) && !pathname.startsWith('/v1') && !isThere(pathname)) { // Vercel shows the page 404 then
    const page = await vite.transformIndexHtml('/404.html', await readFile(join(ROOT, 'web/404.html'), 'utf8'));
    res.writeHead(404, { 'content-type': 'text/html' }).end(page);
    return;
  }
  vite.middlewares(req, res);
});

const vite = await createVite({
  root: join(ROOT, 'web'),
  server: {
    middlewareMode: true,
    hmr: { server: http },
    proxy: { '/v1': process.env.API_URL ?? 'http://127.0.0.1:8860' },
    // Only what the pages import. The project folder also holds .env and the server's database.
    fs: { allow: ['web', 'shared', 'deployments', 'node_modules'].map((folder) => join(ROOT, folder)) },
  },
});

http.listen(PORT, '127.0.0.1', () => console.log(`Nobody Moves on http://127.0.0.1:${PORT}`));
