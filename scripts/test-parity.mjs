#!/usr/bin/env node
// `npm run test:parity`: runs src/lib/solverParity.test.js with SOLVER_PARITY=1 set, the same in
// bash and PowerShell (no cross-env dependency). Extra args pass through to vitest, e.g.
// `npm run test:parity -- --reporter=verbose`. Needs solver-service/.venv (see solver-service/README.md).
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const vitestBin = require.resolve('vitest/vitest.mjs');
const result = spawnSync(
  process.execPath,
  [vitestBin, 'run', 'src/lib/solverParity.test.js', ...process.argv.slice(2)],
  { stdio: 'inherit', env: { ...process.env, SOLVER_PARITY: '1' } },
);
if (result.error) {
  console.error(`test:parity: failed to start vitest: ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
