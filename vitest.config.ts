import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// Unit tests and the half-duplex proofs (AT-6). No network: anything that needs the
// real API lives in tests/at/ and runs through `npm run verify`.
// A test that needs a DOM starts with: // @vitest-environment happy-dom
export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'node',
    include: ['tests/unit/**/*.test.{ts,tsx}', 'tests/at6/**/*.test.{ts,tsx}'],
    testTimeout: 15000,
    restoreMocks: true,
  },
});
