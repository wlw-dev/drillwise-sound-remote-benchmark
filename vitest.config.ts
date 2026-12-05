import { defineConfig } from 'vitest/config';

export default defineConfig({ test: { include: ['tests/**/*.test.ts', 'experiments/beat-this/tests/*.test.ts'], environment: 'node', restoreMocks: true } });
