import { defineConfig } from '@playwright/test'

const direct = process.env.TEST_DIRECT === '1'
const baseURL = process.env.BASE_URL || (direct ? 'http://127.0.0.1:3191' : 'http://127.0.0.1:3091')

export default defineConfig({
  testDir: './tests/e2e',
  workers: 1,
  timeout: 60_000,
  expect: { timeout: direct ? 35_000 : 10_000 },
  reporter: 'list',
  webServer: process.env.BASE_URL ? undefined : {
    command: direct ? 'npx vite preview --outDir dist-app --host 127.0.0.1 --port 3191 --strictPort' : 'npm start',
    url: baseURL,
    env: { HOST: '127.0.0.1', PORT: '3091', ICE_SERVERS: '[]' },
  },
  use: {
    baseURL,
    channel: process.env.BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined),
    launchOptions: {
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
    },
    screenshot: 'only-on-failure',
  },
})
