import * as esbuild from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../..');

await esbuild.build({
  entryPoints: [path.join(__dirname, 'src/extension.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  outfile: path.join(__dirname, 'dist/extension.js'),
  sourcemap: true,
  external: ['vscode', 'sharp', 'tesseract.js'],
  alias: {
    '@clipverse/shared': path.join(rootDir, 'packages/shared/src/index.ts'),
    '@clipverse/content-model': path.join(rootDir, 'packages/content-model/src/index.ts'),
    '@clipverse/security': path.join(rootDir, 'packages/security/src/index.ts'),
    '@clipverse/image-engine': path.join(rootDir, 'packages/image-engine/src/index.ts'),
    '@clipverse/ocr-engine': path.join(rootDir, 'packages/ocr-engine/src/index.ts'),
    '@clipverse/table-engine': path.join(rootDir, 'packages/table-engine/src/index.ts'),
    '@clipverse/capture-core': path.join(rootDir, 'packages/capture-core/src/index.ts'),
    '@clipverse/extraction-providers': path.join(rootDir, 'packages/extraction-providers/src/index.ts'),
    '@clipverse/platform-adapters': path.join(rootDir, 'packages/platform-adapters/src/index.ts'),
    '@clipverse/export-engine': path.join(rootDir, 'packages/export-engine/src/index.ts'),
    '@clipverse/clipboard-engine': path.join(rootDir, 'packages/clipboard-engine/src/index.ts'),
    '@clipverse/history-store': path.join(rootDir, 'packages/history-store/src/index.ts'),
  },
});
