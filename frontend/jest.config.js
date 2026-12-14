// Why Jest: Next.js 14 ships a first-class Jest integration via next/jest
// (SWC transform, jsdom environment, no extra Babel/ts-jest config), and the
// backend already uses Jest, so one runner and one set of conventions cover
// the whole repo. Vitest was not needed: Jest + React Testing Library covers
// these component tests, and a second runner would add a second toolchain
// for no benefit.
const nextJest = require('next/jest');

const createJestConfig = nextJest({ dir: './' });

/** @type {import('jest').Config} */
const config = {
  testEnvironment: 'jest-environment-jsdom',
  setupFilesAfterEnv: ['<rootDir>/jest.setup.js'],
  testMatch: ['**/__tests__/**/*.test.{ts,tsx}'],
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/$1',
  },
};

module.exports = createJestConfig(config);
