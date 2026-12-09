import { defineConfig } from 'vite';

export default defineConfig({
  esbuild: { supported: { 'import-attributes': true } },
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 2000 },
  test: { environment: 'node', include: ['tests/**/*.test.ts'] }
});
