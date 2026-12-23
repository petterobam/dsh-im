/**
 * Fork test entry point: every upstream suite the built-in deployment can run.
 *
 * Two upstream suites assert the npm self-update flow that this fork replaces
 * with the built-in "updates ship with the application" policy. They stay in
 * the tree so a future upstream refresh can diff them, and are skipped here.
 */
import { readdirSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join, relative } from 'node:path';

/** Suites the built-in fork does not run, with the reason. */
const EXCLUDED = new Map([
  ['update-service.test.mjs', 'asserts the upstream npm self-update service, which the built-in fork replaces with the "ships with the app" policy'],
  ['update-ui.test.mjs', 'asserts the upstream npm self-update UI, which the built-in fork replaces with the "ships with the app" policy'],
]);

const testRoot = fileURLToPath(new URL('../test/', import.meta.url));

function collectTests() {
  const suites = [];
  for (const name of readdirSync(testRoot).sort()) {
    if (!name.endsWith('.test.mjs')) continue;
    if (!EXCLUDED.has(name)) suites.push(join(testRoot, name));
  }
  const channelRoot = join(testRoot, 'channels');
  for (const entry of readdirSync(channelRoot, { recursive: true }).sort()) {
    const path = join(channelRoot, String(entry));
    if (!path.endsWith('.test.mjs')) continue;
    if (statSync(path).isFile()) suites.push(path);
  }
  return suites;
}

const suites = collectTests();
if (suites.length === 0) {
  process.stderr.write('dsh-plugin-im: no test suites selected\n');
  process.exit(1);
}
process.stdout.write(`dsh-plugin-im: running ${suites.length} suites, skipping ${EXCLUDED.size}\n`);
for (const [name, reason] of EXCLUDED) process.stdout.write(`  skipped ${name} — ${reason}\n`);

const result = spawnSync(process.execPath, ['--test', ...suites], { stdio: 'inherit' });
process.exit(result.status ?? 1);
