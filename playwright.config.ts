import { defineConfig } from '@playwright/test';
// Start the tool in demo mode first. The tests use the address in BASE_URL.
export default defineConfig({ testDir: 'e2e', timeout: 60_000, workers: 1, retries: 0, reporter: 'list', use: { baseURL: process.env.BASE_URL ?? 'http://localhost:8080', trace: 'on-first-retry', ...(process.env.CHROMIUM_PATH ? { launchOptions: { executablePath: process.env.CHROMIUM_PATH } } : {}) } });
