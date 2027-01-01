import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // tldraw's asset imports use `new URL(..., import.meta.url)`, which breaks when pre-bundled.
  optimizeDeps: { exclude: ['@tldraw/assets'] },
  server: { port: 5173, proxy: { '/api': { target: 'http://localhost:3001', rewrite: (p) => p.replace(/^\/api/, ''), ws: true } } },
});
