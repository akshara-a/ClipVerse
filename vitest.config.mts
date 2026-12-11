import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/**/*.test.ts', 'packages/*/tests/**/*.test.ts'],
    coverage: {
      reporter: ['text', 'json-summary'],
    },
  },
  resolve: {
    alias: {
      '@clipverse/shared': path.resolve(__dirname, 'packages/shared/src/index.ts'),
      '@clipverse/content-model': path.resolve(__dirname, 'packages/content-model/src/index.ts'),
      '@clipverse/security': path.resolve(__dirname, 'packages/security/src/index.ts'),
      '@clipverse/capture-core': path.resolve(__dirname, 'packages/capture-core/src/index.ts'),
      '@clipverse/extraction-providers': path.resolve(__dirname, 'packages/extraction-providers/src/index.ts'),
      '@clipverse/ocr-engine': path.resolve(__dirname, 'packages/ocr-engine/src/index.ts'),
      '@clipverse/table-engine': path.resolve(__dirname, 'packages/table-engine/src/index.ts'),
      '@clipverse/image-engine': path.resolve(__dirname, 'packages/image-engine/src/index.ts'),
      '@clipverse/clipboard-engine': path.resolve(__dirname, 'packages/clipboard-engine/src/index.ts'),
      '@clipverse/export-engine': path.resolve(__dirname, 'packages/export-engine/src/index.ts'),
      '@clipverse/history-store': path.resolve(__dirname, 'packages/history-store/src/index.ts'),
      '@clipverse/platform-adapters': path.resolve(__dirname, 'packages/platform-adapters/src/index.ts'),
    },
  },
});
