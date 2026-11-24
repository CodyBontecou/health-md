import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const dist = fileURLToPath(new URL('../dist/', import.meta.url));

test('private HTTP roles reject transport and unsafe network options before opening a backing', () => {
  const roles = [
    ['sqlite', 'database'],
    ['directory', 'directory'],
    ['object', 'object-store-url'],
  ];
  for (const [entry, backing] of roles) {
    const run = (...options) => spawnSync(process.execPath, [
      '--no-warnings', '--permission', `--allow-fs-read=${dist}`,
      `${dist}desktop/internal/private-agent-data-${entry}-serve-main.mjs`,
      'mcp', 'serve-data', `--${backing}=unused`, '--grant=unused',
      ...(entry === 'object' ? ['--bucket=unused'] : []), ...options,
    ], { encoding: 'utf8', timeout: 5_000 });

    const remote = run('--serve-transport=streamable-http', '--bind=0.0.0.0:0');
    assert.equal(remote.status, 1);
    assert.equal(remote.stdout, '');
    assert.equal(remote.stderr, 'healthmd: Streamable HTTP must bind to loopback; terminate TLS in a co-resident reverse proxy\n');

    const origin = run('--serve-transport=streamable-http', '--allowed-host=localhost',
      '--allowed-host=127.0.0.1', '--allowed-origin=http://foreign.invalid');
    assert.equal(origin.status, 1);
    assert.equal(origin.stdout, '');
    assert.equal(origin.stderr, 'healthmd: unauthenticated Streamable HTTP accepts only loopback Host and Origin values\n');

    for (const options of [['--bind=127.0.0.1:0'], ['--serve-transport=sse']]) {
      const invalid = run(...options);
      assert.equal(invalid.status, 2);
      assert.equal(invalid.stdout, '');
    }
  }
});
