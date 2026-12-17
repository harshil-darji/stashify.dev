// OWNER: S19 app-shell (contract file written by planner; keep the proxy + root).
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const apiPort = Number(process.env.PORT ?? 8787);

export default defineConfig({
  root: 'web',
  plugins: [react()],
  server: {
    port: Number(process.env.WEB_PORT ?? 5173),
    proxy: {
      // SSE (ask/answer/reply/chat) streams through this proxy unbuffered.
      '/api': { target: `http://127.0.0.1:${apiPort}`, changeOrigin: false },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: true,
    target: 'es2022',
    // The editor (Tiptap + KaTeX + highlight.js) is one deliberate chunk; don't nag about it.
    chunkSizeWarningLimit: 2000,
  },
});
