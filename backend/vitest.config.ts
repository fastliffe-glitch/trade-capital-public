import { defineConfig } from 'vitest/config';

// Une seule base de test : les fichiers passent l'un après l'autre.
export default defineConfig({ test: { include: ['test/**/*.test.ts'], globalSetup: ['test/setup.ts'], fileParallelism: false, testTimeout: 20_000, hookTimeout: 30_000 } });
