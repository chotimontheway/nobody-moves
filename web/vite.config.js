import { defineConfig } from 'vite';
import { frame } from './src/ui/frame.js';

const PAGES = ['index', 'rooms', 'room', 'open', 'practice', 'wallet', 'token', 'how', '404'];

// Link previews need a full address. Vercel names the main domain while it builds.
const domain = process.env.VERCEL_PROJECT_PRODUCTION_URL, site = domain && `https://${domain}`;

export default defineConfig({
  root: import.meta.dirname,
  appType: 'mpa',
  plugins: [{
    name: 'frame',
    transformIndexHtml: { order: 'pre', handler: (html, { path }) => frame(html, path.replace(/(index)?\.html$/, ''), site) },
  }],
  build: {
    rolldownOptions: { input: PAGES.map((page) => `${import.meta.dirname}/${page}.html`) },
    chunkSizeWarningLimit: 1800, // the encryption is that large, and only loads when somebody joins a room
  },
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['@zama-fhe/sdk'] }, // it finds its worker and wasm files next to itself
});
