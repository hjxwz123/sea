import { defineConfig } from 'vite';

export default defineConfig({
  server: { host: '0.0.0.0', port: 8082, strictPort: true },
  preview: { host: '0.0.0.0', port: 8082, strictPort: true },
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 2000,
    assetsInlineLimit: 0,
  },
});
