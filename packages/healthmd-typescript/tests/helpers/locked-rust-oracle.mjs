import { spawnSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function runLockedRustOracle(binary, request, maxBuffer) {
  const directory = mkdtempSync(join(tmpdir(), 'healthmd-rust-oracle-'));
  try {
    // The oracle reads to EOF. A regular file delivers EOF independently of Node's sync input pipe.
    const path = join(directory, 'request.json');
    writeFileSync(path, JSON.stringify(request), { flag: 'wx', mode: 0o600 });
    const input = openSync(path, 'r');
    try {
      return spawnSync(binary, [], {
        stdio: [input, 'pipe', 'pipe'],
        encoding: 'utf8',
        timeout: 30_000,
        killSignal: 'SIGKILL',
        maxBuffer,
      });
    } finally {
      closeSync(input);
    }
  } finally {
    rmSync(directory, { recursive: true });
  }
}
