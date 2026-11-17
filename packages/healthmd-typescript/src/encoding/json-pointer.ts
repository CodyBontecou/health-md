import type { JsonValue, JsonEntry } from './types.js';

/* Source-adapted from serde_json 1.0.151 src/value/mod.rs:259–264,779–797.
 * Upstream crate authors: Erick Tryzelaar <erick.tryzelaar@gmail.com>,
 * David Tolnay <dtolnay@gmail.com>. Selected MIT license (verbatim text below).
 * The owning LICENSE-MIT file contains no separate copyright line.
 *
 * Permission is hereby granted, free of charge, to any
 * person obtaining a copy of this software and associated
 * documentation files (the "Software"), to deal in the
 * Software without restriction, including without
 * limitation the rights to use, copy, modify, merge,
 * publish, distribute, sublicense, and/or sell copies of
 * the Software, and to permit persons to whom the Software
 * is furnished to do so, subject to the following
 * conditions:
 *
 * The above copyright notice and this permission notice
 * shall be included in all copies or substantial portions
 * of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF
 * ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED
 * TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A
 * PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT
 * SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
 * CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
 * OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR
 * IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
 * DEALINGS IN THE SOFTWARE.
 */

// Input values and pointer strings contain Unicode scalars, as produced by the
// owning lossless JSON parser. No normalization, coercion or mutation is performed.
const MAXIMUM_USIZE = 18446744073709551615n;

function arrayIndex(token: string): bigint | undefined {
  // usize::from_str accepts only ASCII unsigned decimal here; the source
  // explicitly excludes '+' and a non-single-digit leading zero first.
  if (!token.length || token[0] === '+' || token[0] === '0' && token.length !== 1) return undefined;
  // Any canonical decimal beyond20 digits overflows a64-bit usize. Bound the
  // work before conversion, even for a pointer containing a very long token.
  if (token.length > 20) return undefined;
  let index = 0n;
  for (let at = 0; at < token.length; at++) {
    const digit = token.charCodeAt(at) - 48;
    if (digit < 0 || digit > 9) return undefined;
    index = index * 10n + BigInt(digit);
    if (index > MAXIMUM_USIZE) return undefined;
  }
  return index;
}

/** Source-equivalent Value::pointer for the locked64-bit owning Rust targets. */
export function lookupJsonPointer(value: JsonValue, pointer: string): JsonValue | undefined {
  if (pointer === '') return value;
  if (!pointer.startsWith('/')) return undefined;
  let target: JsonValue | undefined = value;
  for (const part of pointer.split('/').slice(1)) {
    // These are sequential replacements, not a strict RFC escape validator:
    // '~2' is an ordinary literal and '~01' decodes once to '~1'.
    const token = part.replaceAll('~1', '/').replaceAll('~0', '~');
    if (target?.kind === 'object') {
      const entries: readonly JsonEntry[] = target.entries;
      target = undefined;
      // Raw parser AST objects retain duplicates; generic Serde Value has
      // already resolved them with the last occurrence owning the value.
      for (let at = entries.length - 1; at >= 0; at--) {
        const entry: JsonEntry = entries[at]!;
        if (entry.key === token) { target = entry.value; break; }
      }
    } else if (target?.kind === 'array') {
      const index = arrayIndex(token);
      // Convert to Number only AFTER proving the exact integer fits the actual
      // JS array. Native usize overflows and huge in-range indices both miss.
      target = index !== undefined && index < BigInt(target.items.length)
        ? target.items[Number(index)] : undefined;
    } else return undefined;
    if (target === undefined) return undefined;
  }
  return target;
}
