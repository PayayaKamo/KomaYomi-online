import { defineConfig } from '@playwright/test';

const baseURL = 'http://127.0.0.1:5193/KomaYomi-online/';
const engine = process.env.PLAYWRIGHT_BROWSER;
const browserName = engine === 'firefox' || engine === 'webkit' ? engine : 'chromium';

export default defineConfig({
  testDir: './tests',
  use: {
    baseURL,
    locale: 'en-US',
    browserName,
    channel: browserName === 'chromium' ? process.env.PLAYWRIGHT_CHANNEL || 'chrome' : undefined,
    viewport: { width: 1440, height: 900 },
  },
  webServer: {
    command: 'pnpm dev --host 127.0.0.1 --port 5193 --strictPort',
    url: baseURL,
    reuseExistingServer: !process.env.CI,
  },
});
