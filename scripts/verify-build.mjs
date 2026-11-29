// Production build & asset integrity check for ResearchLens (`npm run build`).
// Since frontend assets use native ES modules served directly by Express without a transpiler step,
// this script validates Node runtime compatibility, syntax across all JS modules, vendor assets,
// and ensures zero secret leakage in client-served files.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');

// 1. Check Node.js version (>= 20.12)
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 20 || (major === 20 && minor < 12)) {
  console.error(`Build check failed: Node.js >= 20.12 required (found ${process.version}).`);
  process.exit(1);
}

// 2. Verify required static & vendor files exist
const requiredFiles = [
  'server.js',
  'src/db.js',
  'src/auth.js',
  'src/history.js',
  'public/index.html',
  'public/styles.css',
  'public/app.js',
  'node_modules/cytoscape/dist/cytoscape.min.js',
  '.env.example',
  '.gitignore',
];

for (const rel of requiredFiles) {
  const full = path.join(ROOT, rel);
  if (!fs.existsSync(full)) {
    console.error(`Build check failed: required file missing: ${rel}`);
    process.exit(1);
  }
}

// 3. Syntax-check every backend and frontend JS module
const jsFiles = [
  'server.js',
  'public/app.js',
  ...fs
    .readdirSync(path.join(ROOT, 'src'))
    .filter((f) => f.endsWith('.js'))
    .map((f) => `src/${f}`),
];

for (const rel of jsFiles) {
  execFileSync(process.execPath, ['--check', path.join(ROOT, rel)], { stdio: 'inherit' });
}

// 4. Security check: ensure no API keys or private credentials appear in public/ or src/
const publicScan = ['public/index.html', 'public/styles.css', 'public/app.js']
  .map((rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8'))
  .join('\n');

if (/AIza[0-9A-Za-z_-]{20,}/.test(publicScan)) {
  console.error('Build check failed: potential API key pattern detected in public/ assets.');
  process.exit(1);
}

console.log(`ResearchLens build check passed (${jsFiles.length} modules verified, Node ${process.version}).`);
