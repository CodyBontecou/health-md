// Private configuration-only compatibility lane. This module has no server or backend authority.

type AddressPolicy = 'loopback' | 'remote';
type StartupPolicy = 'loopback_configuration' | 'non_loopback_bind' |
  'unauthenticated_remote_policy' | 'outside_scope';

interface StartupConfiguration {
  bind: AddressPolicy;
  hosts: AddressPolicy[];
  origins: AddressPolicy[];
}

const port = /^(?:0|[1-9][0-9]{0,4})$/u;
const ipv4Parts = /^(?:0|[1-9][0-9]{0,2})$/u;
const fixtureDomain = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+invalid$/iu;
const authorityParts = /^(\[::1?\]|[A-Za-z0-9.-]+)(?::([0-9]+))?$/u;

function ipv4(value: string): AddressPolicy | undefined {
  const parts = value.split('.');
  if (parts.length !== 4 || parts.some(part => !ipv4Parts.test(part) || Number(part) > 255)) return undefined;
  return parts[0] === '127' ? 'loopback' : 'remote';
}

function authority(value: string, kind: 'bind' | 'host' | 'origin'): AddressPolicy | undefined {
  const parsed = authorityParts.exec(value);
  const host = parsed?.[1];
  const selectedPort = parsed?.[2];
  if (!host || (kind === 'bind' && selectedPort === undefined) ||
      (selectedPort !== undefined && (!port.test(selectedPort) || Number(selectedPort) > 65535))) return undefined;
  const v4 = ipv4(host);
  if (v4 !== undefined) return v4;
  if (host.startsWith('[')) {
    // The native Origin URI path does not use the Host header's bracket normalization.
    if (kind === 'origin') return undefined;
    return host === '[::1]' ? 'loopback' : 'remote';
  }
  if (kind === 'bind') return undefined;
  if (host.toLowerCase() === 'localhost') return 'loopback';
  return fixtureDomain.test(host) ? 'remote' : undefined;
}

function startupConfiguration(argv: readonly string[]): StartupConfiguration | undefined {
  if (argv[0] !== 'mcp' || argv[1] !== 'serve-http' || argv.length > 20 || argv.length % 2 !== 0 ||
      argv.some(value => typeof value !== 'string' || value.length > 128 || /[^ -~]/u.test(value))) return undefined;
  const configuration: StartupConfiguration = { bind: 'loopback', hosts: [], origins: [] };
  let hasBind = false;
  for (let index = 2; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (value === undefined) return undefined;
    if (flag === '--bind' && !hasBind) {
      const address = authority(value, 'bind');
      if (address === undefined) return undefined;
      configuration.bind = address;
      hasBind = true;
    } else if (flag === '--allowed-host') {
      const host = authority(value, 'host');
      if (host === undefined) return undefined;
      configuration.hosts.push(host);
    } else if (flag === '--allowed-origin') {
      const parsed = /^https?:\/\/(.+)$/u.exec(value);
      const origin = parsed?.[1] ? authority(parsed[1], 'origin') : undefined;
      if (origin === undefined) return undefined;
      configuration.origins.push(origin);
    } else {
      return undefined;
    }
  }
  return configuration;
}

/** Classify only the private unauthenticated startup subset. No permission to start follows. */
export function evaluatePrivateStreamableHttpStartup(argv: readonly string[]): StartupPolicy {
  const configuration = startupConfiguration(argv);
  if (!configuration) return 'outside_scope';
  if (configuration.bind === 'remote') return 'non_loopback_bind';
  if (configuration.hosts.includes('remote') || configuration.origins.includes('remote')) {
    return 'unauthenticated_remote_policy';
  }
  return 'loopback_configuration';
}

/** Render the one selected, observed pre-backend denial. */
export function privateStreamableHttpStartupDenial(argv: readonly string[]) {
  if (evaluatePrivateStreamableHttpStartup(argv) !== 'unauthenticated_remote_policy') return undefined;
  return {
    exitCode: 1,
    stdout: '',
    stderr: 'healthmd: unauthenticated Streamable HTTP accepts only loopback Host and Origin values\n',
  } as const;
}
