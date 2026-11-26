import { exactScalars, serdeNumberSteps } from './numbers.js';
import type { JsonValue } from './types.js';

const QUANTUM = 65_536;

class ComparisonWork {
  private remaining = QUANTUM;
  constructor(private readonly yieldToHost: () => Promise<void>) {}

  async take(amount: number): Promise<void> {
    while (amount > this.remaining) {
      amount -= this.remaining;
      this.remaining = QUANTUM;
      await this.yieldToHost();
    }
    this.remaining -= amount;
  }
}

async function numberValue(raw: string, work: ComparisonWork) {
  const steps = serdeNumberSteps(raw);
  let remaining = raw.length;
  for (;;) {
    await work.take(Math.min(QUANTUM, remaining));
    const result = steps.next();
    if (result.done) return result.value;
    remaining -= 65_520;
  }
}

/** Compare parsed JSON with the incumbent Serde Value rules. */
export async function serdeJsonEqual(left: JsonValue, right: JsonValue,
  yieldToHost: () => Promise<void>): Promise<boolean> {
  return equalValues(left, right, new ComparisonWork(yieldToHost));
}

async function equalValues(left: JsonValue, right: JsonValue, work: ComparisonWork): Promise<boolean> {
  await work.take(1);
  switch (left.kind) {
    case 'null': return right.kind === 'null';
    case 'boolean': return right.kind === 'boolean' && left.value === right.value;
    case 'string':
      if (right.kind !== 'string' || left.value.length !== right.value.length) return false;
      for (let offset = 0; offset < left.value.length; offset += QUANTUM) {
        const limit = Math.min(offset + QUANTUM, left.value.length);
        await work.take(limit - offset);
        if (left.value.slice(offset, limit) !== right.value.slice(offset, limit)) return false;
      }
      return true;
    case 'number': {
      if (right.kind !== 'number') return false;
      const a = await numberValue(left.lexeme, work);
      const b = await numberValue(right.lexeme, work);
      if (!a || !b) return false;
      if (a.representation === 'binary64') {
        return b.representation === 'binary64' &&
          exactScalars.binary64FromBits(a.bits) === exactScalars.binary64FromBits(b.bits);
      }
      return b.representation === a.representation && a.decimal === b.decimal;
    }
    case 'array':
      if (right.kind !== 'array' || left.items.length !== right.items.length) return false;
      for (let index = 0; index < left.items.length; index++) {
        if (!await equalValues(left.items[index]!, right.items[index]!, work)) return false;
      }
      return true;
    case 'object': {
      if (right.kind !== 'object') return false;
      const a = new Map<string, JsonValue>();
      const b = new Map<string, JsonValue>();
      for (const { key, value } of left.entries) {
        await work.take(key.length + 1);
        a.set(key, value);
      }
      for (const { key, value } of right.entries) {
        await work.take(key.length + 1);
        b.set(key, value);
      }
      if (a.size !== b.size) return false;
      for (const [key, child] of a) {
        const other = b.get(key);
        if (other === undefined || !await equalValues(child, other, work)) return false;
      }
      return true;
    }
  }
}
