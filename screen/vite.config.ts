import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const root = fileURLToPath(new URL('.', import.meta.url));
// Dev only: the core's port comes from core.json; pass it as KB_CORE_URL to proxy the API.
const coreUrl = process.env.KB_CORE_URL ?? 'http://127.0.0.1:4545';

export default defineConfig({
  root,
  // Relative asset URLs so the same dist works from the core and from file:// in Electron.
  base: './',
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true, target: 'es2023', chunkSizeWarningLimit: 1200 },
  server: {
    host: '127.0.0.1',
    // The screen imports the shared song types from ../core.
    fs: { allow: ['..'] },
    proxy: { '/api': { target: coreUrl, changeOrigin: true } },
  },
});
