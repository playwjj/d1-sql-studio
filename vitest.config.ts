import { defineConfig } from 'vitest/config';

// Unit tests for the Worker's pure logic; they run in Node with hand-made
// KV / D1 stand-ins, not in workerd.
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
  },
});
