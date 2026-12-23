import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(currentDir, '..');

execFileSync(process.execPath, ['scripts/build-static-data.mjs'], {
  cwd: repoRoot,
  stdio: 'inherit',
});

const generatedFiles = [
  'wbs/data/gateway-wbs.json',
  'schedule/data/gateway-schedule.json',
  'cost/data/gateway-cost.json',
  'risk/data/risks.json',
  'suite-assets/data/gateway-crosswalk.json',
];

const diff = execFileSync(
  'git',
  ['diff', '--unified=0', '--', ...generatedFiles],
  { cwd: repoRoot, encoding: 'utf8' },
);

const unexpected = diff
  .split('\n')
  .filter((line) => (line.startsWith('+') || line.startsWith('-')) && !line.startsWith('+++') && !line.startsWith('---'))
  .filter((line) => !/^[+-]\s*"generatedAt"\s*:/.test(line));

// Restore timestamp-only changes so the working tree stays clean
execFileSync('git', ['checkout', '--', ...generatedFiles], { cwd: repoRoot, stdio: 'inherit' });

if (unexpected.length) {
  console.error('build-static-data produced non-timestamp diffs:');
  unexpected.slice(0, 30).forEach((line) => console.error(`  ${line}`));
  process.exit(1);
}

console.log('check-static-data: build-static-data produced no non-timestamp diff');
