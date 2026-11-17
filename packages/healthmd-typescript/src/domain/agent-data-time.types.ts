/** Chrono order is a pair: leap nanos >=1e9 MUST NOT be folded into the second. */
export interface AgentDataInstant { readonly seconds: bigint; readonly nanos: number; }
export interface AgentDataDate { readonly days: bigint; readonly text: string; }
