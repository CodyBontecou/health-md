/** A waiter cancellation signal; cancellation does not imply underlying work stopped. */
export interface AgentDataQueryCancellation {
  readonly requested: boolean;
  readonly whenRequested: Promise<void>;
}

export type AgentDataQueryStartStatus = "started" | "duplicate" | "full" | "closed";
const maximumInFlight = 64;

type Entry = {
  readonly signal: AgentDataQueryCancellation;
  readonly cancel: () => void;
};

function createEntry(): Entry {
  let requested = false;
  let requestCancellation!: () => void;
  const whenRequested = new Promise<void>((resolve) => {
    requestCancellation = resolve;
  });
  return {
    signal: Object.freeze({
      get requested(): boolean {
        return requested;
      },
      whenRequested,
    }),
    cancel(): void {
      if (!requested) {
        requested = true;
        requestCancellation();
      }
    },
  };
}

/**
 * Owns at most 64 underlying query promises. The caller owns key canonicalization,
 * permanent used IDs, protocol replies and output ordering. Work must await every
 * operation/native owner it starts, even after its protocol waiter has replied.
 */
export class AgentDataQueryWaiters {
  readonly #entries = new Map<string, Entry>();
  #closing = false;
  #closePromise: Promise<void> | undefined;
  #settleClose: (() => void) | undefined;
  #hasFailure = false;
  #firstFailure: unknown;

  get occupied(): number {
    return this.#entries.size;
  }

  get atCapacity(): boolean {
    return this.occupied >= maximumInFlight;
  }

  has(key: string): boolean {
    return this.#entries.has(key);
  }

  start(
    key: string,
    work: (cancel: AgentDataQueryCancellation) => Promise<void>,
  ): AgentDataQueryStartStatus {
    if (this.#closing) return "closed";
    if (this.#entries.has(key)) return "duplicate";
    if (this.atCapacity) return "full";

    const entry = createEntry();
    this.#entries.set(key, entry);
    // Register before calling work, including synchronously reentrant cancellation.
    try {
      const pending = work(entry.signal);
      void Promise.resolve(pending).then(
        () => this.#finished(key, entry, false, undefined),
        (failure: unknown) => this.#finished(key, entry, true, failure),
      );
    } catch (failure: unknown) {
      this.#finished(key, entry, true, failure);
    }
    return "started";
  }

  cancel(key: string): boolean {
    const entry = this.#entries.get(key);
    if (entry === undefined) return false;
    entry.cancel();
    return true;
  }

  /** Cancels current waiters and drains all underlying work before reporting failure. */
  close(): Promise<void> {
    if (this.#closePromise !== undefined) return this.#closePromise;
    this.#closing = true;
    this.#closePromise = new Promise<void>((resolve, reject) => {
      this.#settleClose = () => {
        if (this.#hasFailure) reject(this.#firstFailure);
        else resolve();
      };
    });
    for (const entry of this.#entries.values()) entry.cancel();
    this.#completeCloseIfDrained();
    return this.#closePromise;
  }

  #finished(key: string, entry: Entry, failed: boolean, failure: unknown): void {
    if (failed && !this.#hasFailure) {
      this.#hasFailure = true;
      this.#firstFailure = failure;
    }
    // Identity guards keep a late completion from retiring any successor owner.
    if (this.#entries.get(key) === entry) this.#entries.delete(key);
    this.#completeCloseIfDrained();
  }

  #completeCloseIfDrained(): void {
    if (this.#closing && this.#entries.size === 0) {
      const settle = this.#settleClose;
      this.#settleClose = undefined;
      settle?.();
    }
  }
}
