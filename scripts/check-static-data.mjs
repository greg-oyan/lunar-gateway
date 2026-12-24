import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(currentDir, '..');

const generatedFiles = [
  'wbs/data/gateway-wbs.json',
  'schedule/data/gateway-schedule.json',
  'cost/data/gateway-cost.json',
  'risk/data/risks.json',
  'suite-assets/data/gateway-crosswalk.json',
];

function stripGeneratedAt(text) {
  return text
    .split(/\r?\n/)
    .filter((line) => !/^\s*"generatedAt"\s*:/.test(line))
    .join('\n');
}

const originals = new Map();
for (const relPath of generatedFiles) {
  const absPath = path.join(repoRoot, relPath);
  originals.set(relPath, await fs.readFile(absPath));
}

const changed = [];
try {
  execFileSync(process.execPath, ['scripts/build-static-data.mjs'], {
    cwd: repoRoot,
    stdio: 'inherit',
  });

  for (const relPath of generatedFiles) {
    const absPath = path.join(repoRoot, relPath);
    const before = originals.get(relPath).toString('utf8');
    const after = await fs.readFile(absPath, 'utf8');
    if (stripGeneratedAt(before) !== stripGeneratedAt(after)) {
      changed.push(relPath);
    }
  }
} finally {
  // Always restore the original working-copy bytes (preserves any unstaged edits)
  for (const [relPath, bytes] of originals.entries()) {
    await fs.writeFile(path.join(repoRoot, relPath), bytes);
  }
}

if (changed.length) {
  console.error(`build-static-data produced non-timestamp diffs in: ${changed.join(', ')}`);
  process.exit(1);
}

console.log('check-static-data: build-static-data produced no non-timestamp diff');
