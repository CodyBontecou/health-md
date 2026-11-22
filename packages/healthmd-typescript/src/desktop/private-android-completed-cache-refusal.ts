import { dataFields } from './internal/native-query.js';
import { writeDesktopJson, type DesktopOutput } from './json.js';

const jobId = '01234567-89ab-4cde-8012-3456789ac202';
const role = 'private_completed_generated_v2_cache_refusal';
const unavailable = 'healthmd: private Android completed generated resume unavailable\n';
const taken = new WeakSet<object>();
const digest = /^[0-9a-f]{64}$/u;

/** The native owner has bound the existing Completed APPEND record and its cached receipt. */
export interface NativeCompletedGeneratedCacheRefusal {
  readonly role: typeof role;
  readonly jobId: typeof jobId;
  readRetainedCacheIntegrity(): Promise<unknown>;
}

export const completedCacheRefusalArgv: readonly string[] = Object.freeze([
  '--json', 'resume', jobId, '--timeout', '5', '--wake-timeout', '0',
]);

async function checkCache(value: unknown): Promise<void> {
  if (value === null || typeof value !== 'object' || !Object.isFrozen(value) || taken.has(value)) throw Error();
  const binding = dataFields(value, ['role', 'jobId', 'readRetainedCacheIntegrity']);
  const { readRetainedCacheIntegrity } = binding;
  if (binding.role !== role || binding.jobId !== jobId || typeof readRetainedCacheIntegrity !== 'function') throw Error();
  taken.add(value);
  const reply: unknown = Reflect.apply(readRetainedCacheIntegrity, value, []);
  if (reply === null || typeof reply !== 'object' || Object.getPrototypeOf(reply) !== Promise.prototype ||
      Object.hasOwn(reply, 'then') || Object.hasOwn(reply, 'constructor')) throw Error();
  const terminal: unknown = await Promise.prototype.then.call(reply);
  if (!Object.isFrozen(terminal)) throw Error();
  const view = dataFields(terminal, ['version', 'jobId', 'productId', 'state', 'descriptorStatus',
    'descriptorBytes', 'cachedReceiptBytes', 'descriptorSha256', 'cachedReceiptSha256']);
  const { descriptorSha256, cachedReceiptSha256 } = view;
  if (view.version !== 2 || view.jobId !== jobId || view.productId !== 'generated_files_v1' ||
      view.state !== 'completed' || view.descriptorStatus !== 'success' ||
      view.descriptorBytes !== 450 || view.cachedReceiptBytes !== view.descriptorBytes ||
      typeof descriptorSha256 !== 'string' || descriptorSha256.length !== 64 || !digest.test(descriptorSha256) ||
      typeof cachedReceiptSha256 !== 'string' || cachedReceiptSha256.length !== 64 || !digest.test(cachedReceiptSha256) ||
      descriptorSha256 === cachedReceiptSha256) throw Error();
}

export async function refuseBoundCompletedGeneratedCache(value: unknown, output: DesktopOutput): Promise<1> {
  try {
    await checkCache(value);
  } catch {
    output.stderr.write(unavailable);
    return 1;
  }
  writeDesktopJson({
    command: 'healthmd resume',
    error: 'invalid_direct_response',
    help_command: 'healthmd resume --help',
    message: 'The mobile source returned an invalid or rejected direct response.',
    next_actions: [
      { action: 'Do not consume, append, merge, or manually repair the rejected result.' },
      { command_template: 'healthmd status --job <JOB_UUID>',
        description: 'Inspect durable state and resume only when the exact job remains resumable.' },
    ],
    schema: 'healthmd.cli_error',
    schema_version: 1,
    status: 'failure',
  }, output);
  return 1;
}
