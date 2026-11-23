const initialBackoffMillis = 250;
const maximumBackoffMillis = 2_000;
const progressIntervalMillis = 10_000;
const maximumTimeoutSeconds = 3_600;

type WaitEnded = { kind: 'cancelled' } | { kind: 'timed_out' };

export type DirectWakeResult<Failure> =
  | { kind: 'ready' }
  | WaitEnded
  | { kind: 'failed'; failure: Failure };

type Readiness<Failure> =
  | DirectWakeResult<Failure>
  | { kind: 'inactive' }
  | { kind: 'unreachable' }
  | { kind: 'attempt_timed_out' };

export interface DirectWakeProgress {
  readonly elapsedSeconds: number;
  readonly timeoutSeconds: number;
  readonly message: string;
}

export interface DirectWakeListener<Failure> {
  readonly platform: 'ios' | 'android' | 'unknown';
  /** Follow the selected authenticated peer on this listener. Enforce both the attempt and window deadlines. */
  readiness(attemptTimeoutMillis: number, windowDeadlineMillis: number): Promise<Readiness<Failure>>;
  /** Native checks enrollment and attempts the health-free nudge. Transport failure stays best-effort. */
  requestEnrolledWake(windowDeadlineMillis: number): Promise<'attempted' | 'skipped' | WaitEnded>;
  close(): void | Promise<void>;
}

export interface DirectWakePorts<Failure> {
  /** Resolve the selected source and bind one native listener before starting the window. */
  open(): Promise<DirectWakeListener<Failure>>;
  monotonicMillis(): number | Promise<number>;
  cancelled(): boolean | Promise<boolean>;
  /** Wait on the same native clock and cancellation signal used for readiness. */
  waitUntil(deadlineMillis: number): Promise<'elapsed' | 'cancelled'>;
  progress(event: DirectWakeProgress): void | Promise<void>;
}

/** Private shared retry policy. The native ports retain credentials, networking and cancellation ownership. */
export async function waitForActiveDirectSource<Failure>(
  timeoutSeconds: number,
  requestWake: boolean,
  ports: DirectWakePorts<Failure>,
): Promise<DirectWakeResult<Failure>> {
  if (!Number.isSafeInteger(timeoutSeconds) || timeoutSeconds < 0 || timeoutSeconds > maximumTimeoutSeconds) {
    throw new RangeError('Direct wake window must be between 0 and 3600 seconds.');
  }
  if (timeoutSeconds === 0) return { kind: 'ready' };

  const listener = await ports.open();
  try {
    const started = await ports.monotonicMillis();
    const deadline = started + timeoutSeconds * 1_000;
    let backoff = initialBackoffMillis;
    let wakeAttempted = !requestWake || listener.platform === 'android';
    let wakeNotificationRequested = false;
    let waitingReported = false;
    let nextProgress = progressIntervalMillis;

    for (;;) {
      if (await ports.cancelled()) return { kind: 'cancelled' };
      const attemptStarted = await ports.monotonicMillis();
      const remaining = deadline - attemptStarted;
      if (remaining <= 0) return { kind: 'timed_out' };
      const attemptTimeout = Math.min(remaining, backoff);
      const result = await listener.readiness(attemptTimeout, deadline);
      switch (result.kind) {
        case 'ready':
        case 'cancelled':
        case 'timed_out':
        case 'failed':
          return result;
        case 'inactive':
        case 'unreachable':
        case 'attempt_timed_out':
          break;
      }

      if (!wakeAttempted) {
        wakeAttempted = true;
        const wake = await listener.requestEnrolledWake(deadline);
        if (typeof wake !== 'string') return wake;
        wakeNotificationRequested = wake === 'attempted';
      }

      const message = listener.platform === 'android'
        ? 'Waiting for Android; open Health.md.'
        : wakeNotificationRequested
          ? 'Waiting for iPhone; open Health.md or tap its wake notification if it arrives.'
          : 'Waiting for iPhone; open Health.md.';
      const elapsed = await ports.monotonicMillis() - started;
      const report = () => ports.progress({
        elapsedSeconds: Math.floor(elapsed / 1_000),
        timeoutSeconds,
        message,
      });
      if (!waitingReported) {
        waitingReported = true;
        await report();
        while (elapsed >= nextProgress) nextProgress += progressIntervalMillis;
      } else {
        while (elapsed >= nextProgress) {
          await report();
          nextProgress += progressIntervalMillis;
        }
      }

      const now = await ports.monotonicMillis();
      if (now >= deadline) return { kind: 'timed_out' };
      const waitDeadline = Math.min(attemptStarted + attemptTimeout, deadline);
      if (waitDeadline > now && await ports.waitUntil(waitDeadline) === 'cancelled') {
        return { kind: 'cancelled' };
      }
      backoff = Math.min(backoff * 2, maximumBackoffMillis);
    }
  } finally {
    await listener.close();
  }
}
