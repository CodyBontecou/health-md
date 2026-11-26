const terminalStatuses = new Set(['COMPLETE', 'PARTIAL', 'FAILED']);
const otherEvents = new Set(['PENDING', 'RUNNING', 'CANCELLED', 'item']);
const streamEnds = new Set(['closed', 'cancelled', 'failed']);

/** Resolve whether a provider stream may proceed to native raw finalization. */
export function compareAndroidRawProviderTermination(request: readonly unknown[]): string | undefined {
  if (request.length !== 3) return undefined;
  const [, events, end] = request;
  if (!Array.isArray(events) || events.length > 256 ||
      !events.every(event => typeof event === 'string' && (terminalStatuses.has(event) || otherEvents.has(event))) ||
      typeof end !== 'string' || !streamEnds.has(end)) return undefined;

  let terminal: string | null = null;
  for (const event of events) {
    if (terminal !== null) return JSON.stringify(['output-after-terminal', null]);
    if (event === 'CANCELLED') return JSON.stringify(['cancelled', null]);
    if (terminalStatuses.has(event)) terminal = event;
  }
  if (end === 'cancelled') return JSON.stringify(['cancelled', null]);
  if (end === 'failed') terminal = 'FAILED';
  return JSON.stringify([terminal === null ? 'missing-terminal' : 'terminal', terminal]);
}
