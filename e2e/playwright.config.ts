import { defineConfig } from '@playwright/test';
import path from 'node:path';

// WorkSphere E2E config (Assessment 12).
//
// Playwright starts all three services before the tests and waits for each
// one's health endpoint, so `npx playwright test` is the only command needed.
// Ports are the same as local development (frontend 3000, API 4000,
// analytics 8000); if any of them is already in use on your machine, stop
// the other copy first — reuseExistingServer is on, so a stray dev server
// on one of these ports would be silently reused instead of a fresh one.
//
// Test-only secrets: the values below are NOT real secrets. They only have
// to match between the API and the analytics service for the duration of
// the test run (SERVICE_API_KEY) and to sign throwaway JWTs
// (JWT_*_SECRET). Never copy them into a real environment.
const testEnv = {
  DATABASE_URL: '',
  REDIS_URL: '',
  JWT_ACCESS_SECRET: 'test-access-secret',
  JWT_REFRESH_SECRET: 'test-refresh-secret',
  SERVICE_API_KEY: 'test-service-key',
  ANALYTICS_URL: 'http://localhost:8000',
  NODE_ENV: 'test',
};

const repoRoot = path.resolve(__dirname, '..');

export default defineConfig({
  testDir: './tests',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  // One worker: the tests share a single in-memory API instance, and each
  // test registers its own user/organisation, so serial execution keeps
  // the runs deterministic.
  workers: 1,
  fullyParallel: false,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:3000',
    trace: 'retain-on-failure',
    // Use the full Chromium build, not the smaller headless-shell build:
    // headless mode works the same, and it keeps the suite runnable
    // wherever `playwright install chromium` succeeded.
    launchOptions: { channel: 'chromium' },
  },
  webServer: [
    {
      // Express API — in-memory store (DATABASE_URL empty) and in-memory
      // job queue (REDIS_URL empty), so no Postgres or Redis is needed.
      command: 'npm --workspace backend run dev',
      cwd: repoRoot,
      url: 'http://localhost:4000/health',
      timeout: 120_000,
      reuseExistingServer: true,
      env: { ...testEnv, PORT: '4000' },
    },
    {
      // FastAPI analytics service. Requires `pip install -r
      // analytics/requirements.txt` first (see e2e/README.md); the API
      // proxies analytics calls to it with X-Service-Key.
      // Prefer the project's venv python when it exists (local dev creates
      // analytics/.venv; plain `python3` has no uvicorn there), otherwise
      // fall back to `python3` (CI, where setup-python put uvicorn on PATH).
      command:
        'sh -c "if [ -x .venv/bin/python ]; then .venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port 8000; else python3 -m uvicorn app.main:app --host 127.0.0.1 --port 8000; fi"',
      cwd: path.join(repoRoot, 'analytics'),
      url: 'http://localhost:8000/health',
      timeout: 120_000,
      reuseExistingServer: true,
      env: { SERVICE_API_KEY: 'test-service-key' },
    },
    {
      // Next.js frontend (dev mode) pointed at the local API.
      command: 'npm --workspace frontend run dev',
      cwd: repoRoot,
      url: 'http://localhost:3000',
      timeout: 180_000,
      reuseExistingServer: true,
      env: {
        NEXT_PUBLIC_API_URL: 'http://localhost:4000/api/v1',
        PORT: '3000',
      },
    },
  ],
});
