import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig({
  root: path.resolve(__dirname, 'packages/web'),
  plugins: [react()],
  build: {
    outDir: path.resolve(__dirname, 'packages/web/dist'),
    emptyOutDir: true,
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:4025',
        changeOrigin: true,
      },
      '/dev': {
        target: 'http://127.0.0.1:4025',
        changeOrigin: true,
      },
      '/ws': {
        target: 'ws://127.0.0.1:4025',
        ws: true,
      },
    },
  },
});
