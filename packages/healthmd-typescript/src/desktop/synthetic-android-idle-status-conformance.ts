import { writeDesktopJson } from './json.js';

export class PrivateAndroidIdleStatusScope extends Error {
  constructor() {
    super('Private Android idle status unavailable.');
    this.name = 'PrivateAndroidIdleStatusScope';
  }
}

function statusFacts(marker: unknown): Readonly<{ protectedDataAvailable: boolean; port: number }> {
  if (marker === null || typeof marker !== 'object') throw new PrivateAndroidIdleStatusScope();
  const prototype = Object.getPrototypeOf(marker);
  const keys = ['version', 'route', 'protectedDataAvailable', 'port'] as const;
  if ((prototype !== Object.prototype && prototype !== null) || !Object.isFrozen(marker) ||
      Reflect.ownKeys(marker).length !== keys.length) {
    throw new PrivateAndroidIdleStatusScope();
  }

  const [version, route, protectedDataAvailable, port] = keys.map(key => {
    const member = Object.getOwnPropertyDescriptor(marker, key);
    if (!member || !Object.hasOwn(member, 'value')) throw new PrivateAndroidIdleStatusScope();
    return member.value as unknown;
  });
  if (version !== 1 || route !== 'android_direct_idle_status' ||
      typeof protectedDataAvailable !== 'boolean' || typeof port !== 'number' ||
      !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new PrivateAndroidIdleStatusScope();
  }
  return { protectedDataAvailable, port };
}

/** Formats the fixed synthetic status authorized by the native owner. */
export function projectSyntheticAndroidIdleStatus(marker: unknown): string {
  if (arguments.length !== 1) throw new PrivateAndroidIdleStatusScope();
  let facts: ReturnType<typeof statusFacts>;
  try {
    facts = statusFacts(marker);
  } catch {
    throw new PrivateAndroidIdleStatusScope();
  }

  let stdout = '';
  writeDesktopJson({
    active_export: null,
    direct_cli: {
      installation_id: '55555555-6666-4777-8888-999999999999',
      paired: true,
      port: facts.port,
      protocol_version: 2,
      service_type: null,
      transport: 'manual-ip',
    },
    iphone: null,
    source: {
      active_job_id: null,
      app_active: true,
      app_version: '3.5.2',
      available_products: ['android_provider_native_snapshot_v1', 'generated_files_v1'],
      connected: true,
      export_in_progress: false,
      message: 'Authenticated Android readiness received.',
      name: 'Android',
      platform: 'android',
      protected_data_available: facts.protectedDataAvailable,
    },
    wake_window: {
      enabled: true,
      enrollment: { mode: 'wait_only', state: 'unavailable' },
      timeout_seconds: 120,
    },
  }, {
    stdout: { write(value) { stdout = value; } },
    stderr: { write() { throw new PrivateAndroidIdleStatusScope(); } },
  });
  return stdout;
}
