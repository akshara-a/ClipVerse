import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const extDir = path.resolve(rootDir, 'apps/vscode-extension');
const stageDir = path.resolve(extDir, '.vsix-stage');

console.log('1. Building ClipVerse extension bundle...');
execFileSync('pnpm.cmd', ['--filter', 'clipverse', 'build'], {
  cwd: rootDir,
  stdio: 'inherit',
  shell: true,
});

console.log('2. Preparing self-contained VSIX staging directory...');
await fs.rm(stageDir, { recursive: true, force: true });
await fs.mkdir(stageDir, { recursive: true });

await fs.cp(path.join(extDir, 'dist'), path.join(stageDir, 'dist'), { recursive: true });
await fs.cp(path.join(extDir, 'media'), path.join(stageDir, 'media'), { recursive: true });
for (const optionalFile of ['LICENSE', 'README.md']) {
  const srcPath = path.join(rootDir, optionalFile);
  try {
    await fs.copyFile(srcPath, path.join(stageDir, optionalFile));
  } catch {
    // Optional metadata file not present
  }
}

const pkgRaw = await fs.readFile(path.join(extDir, 'package.json'), 'utf8');
const pkg = JSON.parse(pkgRaw);
const filteredDeps = {};
for (const [name, version] of Object.entries(pkg.dependencies ?? {})) {
  if (!name.startsWith('@clipverse/')) {
    filteredDeps[name] = version;
  }
}
pkg.dependencies = filteredDeps;
delete pkg.scripts;
await fs.writeFile(path.join(stageDir, 'package.json'), JSON.stringify(pkg, null, 2), 'utf8');

await fs.writeFile(
  path.join(stageDir, '.vscodeignore'),
  ['**/*.map', 'node_modules/.cache/**'].join('\n'),
  'utf8',
);

console.log('3. Installing production runtime dependencies (sharp, tesseract.js, jszip)...');
execFileSync('npm.cmd', ['install', '--omit=dev', '--no-package-lock'], {
  cwd: stageDir,
  stdio: 'inherit',
  shell: true,
});

console.log('4. Packaging VSIX...');
const vsceBin = path.join(rootDir, 'node_modules', '.bin', 'vsce.cmd');
const outVsix = path.join(extDir, `${pkg.name}-${pkg.version}.vsix`);
execFileSync(vsceBin, ['package', '--out', outVsix], {
  cwd: stageDir,
  stdio: 'inherit',
  shell: true,
});

console.log('5. Cleaning up staging directory...');
await fs.rm(stageDir, { recursive: true, force: true });
console.log(`Packaged self-contained VSIX: ${outVsix}`);
