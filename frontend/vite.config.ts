import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';

// The Python server serves an explicit allowlist of asset paths (see server.py), so the build emits fixed names
// and a single script. Responses are sent with Cache-Control: no-store, so no content hash is needed.
export default defineConfig(({command}) => ({
  plugins: [react()],
  base: command === 'build' ? '/static/ui/' : '/',
  build: {
    outDir: '../dbworkbench/static/ui',
    emptyOutDir: true,
    modulePreload: false,
    rollupOptions: {output: {entryFileNames: 'app.js', codeSplitting: false}},
  },
  // `npm run dev` serves the page; API calls go to a locally running `python -m dbworkbench`.
  server: {proxy: {'/api': 'http://127.0.0.1:8765', '/static': 'http://127.0.0.1:8765'}},
}));
