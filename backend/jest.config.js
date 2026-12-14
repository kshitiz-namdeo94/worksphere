/** @type {import('jest').Config} */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/tests'],
  testMatch: ['**/*.test.ts'],
  setupFiles: ['<rootDir>/tests/setup.ts'],
  // Coverage (Assessment 12): measured 2026-12-05 with `npm run test:coverage`
  // — statements 68.40%, branches 49.29%, functions 63.85%, lines 68.40%.
  // Thresholds sit just below the measured numbers, so the suite must not
  // regress; they only apply when coverage is collected, not on `npm test`.
  collectCoverageFrom: ['src/**/*.ts'],
  coverageThreshold: {
    global: { statements: 65, branches: 45, functions: 60, lines: 65 },
  },
};
