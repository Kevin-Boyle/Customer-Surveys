import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const page = (p: string) => fileURLToPath(new URL(`./src/web/${p}`, import.meta.url));
export default defineConfig({
  root: page(''),
  plugins: [react()],
  build: { outDir: fileURLToPath(new URL('./dist', import.meta.url)), emptyOutDir: true, rollupOptions: { input: { staff: page('index.html'), survey: page('survey.html') } } },
  test: { root: fileURLToPath(new URL('.', import.meta.url)), include: ['test/**/*.test.ts'], env: { MODE: 'demo', MASTER_KEY: 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcH', DATABASE_URL: 'postgres://unused' }, testTimeout: 60_000, hookTimeout: 60_000 },
});
