import { Buffer } from 'node:buffer';

// Build-time synthetic fixture material only. This module is not part of the JS
// runtime closure and does not read credentials, persisted records or OS state.
function uuidBytes(value) {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value) ||
      value === '00000000-0000-0000-0000-000000000000') throw Error('Invalid synthetic fixture UUID');
  return `healthmd_conformance::Uuid{{${[...Buffer.from(value.replaceAll('-', ''), 'hex')].map(byte => '0x' + byte.toString(16).padStart(2, '0')).join(', ')}}}`;
}

function nativeString(value) {
  if (typeof value !== 'string' || !value.isWellFormed()) throw Error('Invalid synthetic fixture string');
  const bytes = Buffer.from(value, 'utf8');
  const literals = [];
  for (let at = 0; at < bytes.length; at += 128) {
    literals.push('"' + [...bytes.subarray(at, at + 128)].map(byte => '\\x' + byte.toString(16).padStart(2, '0')).join('') + '"');
  }
  // Explicit byte length retains embedded NUL, unlike std::string(const char*).
  return `std::string(${literals.length ? literals.join('\n') : '""'}, ${bytes.length})`;
}

/** Emit typed native vectors from one already-qualified, immutable success case. */
export function nativeFixtureHeader(sample) {
  const reply = sample?.native_reply;
  if (reply?.status !== 'success' || !Array.isArray(reply.sources)) throw Error('Synthetic success fixture required');
  const identity = uuidBytes(reply.installationId);
  const clients = reply.sources.map(source => {
    const platform = source.platform === null ? 'absent' : source.platform;
    if (platform !== 'absent' && platform !== 'ios' && platform !== 'android') throw Error('Invalid synthetic fixture platform');
    // Fixed test-only material: genuine 32-byte native vectors, never JSON
    // placeholders or length labels, and never copied into the JS closure.
    const reconnect = 'std::vector<std::uint8_t>{' + Array(32).fill('0x07').join(', ') + '}';
    return `healthmd_conformance::Client{
${uuidBytes(source.installationId)},
${nativeString(source.displayName)},
healthmd_conformance::Platform::${platform},
${reconnect},
${nativeString(source.pairedAtUtcSeconds)},
${nativeString(source.lastConnectedAtUtcSeconds)}
}`;
  });
  return `#pragma once
// Synthetic typed native fixture only; not a persisted trust decoder or OS store.
#include "retained-context.h"
namespace healthmd_proof {
inline healthmd_conformance::Identity fixedIdentity() {
  return healthmd_conformance::Identity{1, ${identity}};
}
inline healthmd_conformance::TrustResult fixedTrust() {
  return healthmd_conformance::TrustState{
${identity},
{${clients.join(',\n')}}
};
}
}  // namespace healthmd_proof
`;
}
