import { inventories } from '../generated/registry.js';

interface Binding {
  status: string; selection_id?: string; label_key?: string; reference_name?: string;
  category_id?: string; unit?: string; kind?: string; source_aggregation?: string;
  default_enabled?: boolean; archive_only?: boolean; availability_key?: string;
  authorization_key?: string; source_selector?: string; related_semantic_ids?: string[]; ordinal?: number;
}
interface Metric { semantic_id: string; reference_name: string; capability_id: string; apple: Binding; android: Binding }
interface Output {
  selection_id?: string; selection_ids?: string[]; surface: string; key: string; unit?: string;
  daily_aggregation?: string; rollup?: string; alias_kind?: string; platform_native?: boolean;
  condition?: string; enabled_by_default?: boolean;
}
interface Profile {
  id: string; public_profile_id: string; public_schema: string; public_schema_version: number;
  profile_revision: number; platform: 'apple' | 'android'; ordered_selection_ids: string[];
  unavailable_selection_ids: string[]; outputs: Output[];
}
interface Document {
  registry_version: number; profiles: Profile[]; metrics: Metric[];
  categories: {platform: string; category_id: string; label_key: string; ordinal: number}[];
  legacy_unavailable: {android: {selection_id: string; category_id: string; label_key: string; reason_key: string}[]};
}
// Only build-generated, digest-checked embedded data is accepted. There is no external registry loader.
const documents = inventories as unknown as readonly {sha256: string; document: Document}[];
const ids = ['apple_health_data_v7', 'apple_health_data_v8', 'android_frozen_v4',
  'android_analytical_v5', 'apple_health_data_v11', 'android_sleep_v6'];
type FailureCode = 'invalid_request' | 'unsupported_registry_profile' | 'unsupported_registry_version' | 'invalid_registry';
const messages: Record<FailureCode, string> = {
  invalid_request: 'registry request is invalid', unsupported_registry_profile: 'metric registry profile is unsupported',
  unsupported_registry_version: 'registry version is unsupported', invalid_registry: 'metric registry is invalid',
};
function failure(code: FailureCode): string { return JSON.stringify({ok: false, error: {code, message: messages[code]}}); }

/** UTF-8 length with invalid Unicode rejection, independent of TextEncoder/native APIs. */
function utf8Length(value: string): number {
  let size = 0;
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = value.charCodeAt(++i);
      if (!(next >= 0xdc00 && next <= 0xdfff)) throw Error('invalid_request');
      size += 4;
    } else if (c >= 0xdc00 && c <= 0xdfff) throw Error('invalid_request');
    else size += c < 0x80 ? 1 : c < 0x800 ? 2 : 3;
  }
  return size;
}

interface Request {profile_id: string; registry_version: number; registry_sha256: string}
function parseRequest(text: string): Request {
  if (utf8Length(text) > 1024) throw Error('invalid_request');
  // Closed flat grammar preserves serde's duplicate-key and integer-token rejection.
  const string = '"(?:[^"\\\\\\x00-\\x1f]|\\\\(?:["\\\\/bfnrt]|u[0-9a-fA-F]{4}))*"';
  const token = new RegExp(`[ \\t\\r\\n]*(${string})[ \\t\\r\\n]*:[ \\t\\r\\n]*(${string}|(?:0|[1-9][0-9]*))[ \\t\\r\\n]*`, 'y');
  const result: Record<string, string | number> = Object.create(null) as Record<string, string | number>;
  const body = text.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '');
  if (!body.startsWith('{') || !body.endsWith('}')) throw Error('invalid_request');
  let at = 1;
  for (let count = 0; count < 3; count++) {
    token.lastIndex = at;
    const match = token.exec(body);
    if (!match || !match[1] || !match[2]) throw Error('invalid_request');
    const key: string = JSON.parse(match[1]);
    const value: string | number = JSON.parse(match[2]);
    if (Object.hasOwn(result, key)) throw Error('invalid_request');
    if (typeof value === 'string') utf8Length(value);
    result[key] = value;
    at = token.lastIndex;
    if (count < 2 && body[at++] !== ',') throw Error('invalid_request');
  }
  if (at !== body.length - 1 || Object.keys(result).length !== 3 ||
      typeof result.profile_id !== 'string' || typeof result.registry_sha256 !== 'string' ||
      typeof result.registry_version !== 'number' || result.registry_version > 0xffff_ffff) throw Error('invalid_request');
  return result as unknown as Request;
}

/** Coarse bounded M1 read-only operation. No SDK, I/O, secrets, ambient time or locale. */
export function executeRegistryRequest(text: string): string {
  let request: Request;
  try { request = parseRequest(text); } catch { return failure('invalid_request'); }
  const {profile_id: id, registry_version: version, registry_sha256: hash} = request;
  if (!ids.includes(id)) return failure('unsupported_registry_profile');
  const sleep = id === 'apple_health_data_v11' || id === 'android_sleep_v6';
  if (sleep ? version !== 2 && version !== 3 : version !== 1) return failure('unsupported_registry_version');
  const inventory = documents.find(x => x.sha256 === hash);
  if (!inventory) return failure('unsupported_registry_profile');
  const index = documents.indexOf(inventory);
  const compatible = index === 0 ? ['apple_health_data_v7', 'android_frozen_v4', 'android_analytical_v5'].includes(id)
    : index === 1 ? ['apple_health_data_v8', 'android_frozen_v4', 'android_analytical_v5'].includes(id) : sleep;
  if (!compatible) return failure('unsupported_registry_profile');
  const doc = inventory.document;
  if (doc.registry_version !== version) return failure('invalid_registry');
  const profile = doc.profiles.find(x => x.id === id);
  if (!profile) return failure('unsupported_registry_profile');
  const bindings = new Map(doc.metrics.filter(x => x[profile.platform].status === 'backed')
    .map(x => [x[profile.platform].selection_id, {metric: x, binding: x[profile.platform]}]));
  const categories = doc.categories.filter(x => x.platform === profile.platform)
    .map(x => ({category_id: x.category_id, label_key: x.label_key, ordinal: x.ordinal}));
  const metrics = profile.ordered_selection_ids.map(selection_id => {
    const {metric: m, binding: b} = bindings.get(selection_id)!;
    return {semantic_id: m.semantic_id, selection_id, label_key: b.label_key!,
      reference_name: b.reference_name ?? m.reference_name, category_id: b.category_id!, unit: b.unit!,
      kind: b.kind ?? 'summary', source_aggregation: b.source_aggregation!, default_enabled: b.default_enabled!,
      archive_only: b.archive_only ?? false, availability_key: b.availability_key!, authorization_key: b.authorization_key ?? 'native',
      capability_id: m.capability_id, source_selector: b.source_selector ?? selection_id,
      related_semantic_ids: b.related_semantic_ids ?? [], ordinal: b.ordinal!};
  });
  const unavailable_metrics = profile.unavailable_selection_ids.map(selection_id => {
    const x = doc.legacy_unavailable.android.find(x => x.selection_id === selection_id)!;
    return {selection_id, category_id: x.category_id, label_key: x.label_key, reason_key: x.reason_key};
  });
  const outputs = profile.outputs.map((x, ordinal) => ({selection_ids: x.selection_id ? [x.selection_id] : x.selection_ids ?? [],
    surface: x.surface, key: x.key, unit: x.unit ?? '', daily_aggregation: x.daily_aggregation ?? '', rollup: x.rollup ?? '',
    alias_kind: x.alias_kind ?? 'none', platform_native: x.platform_native ?? false,
    condition: x.condition ?? 'default', enabled_by_default: x.enabled_by_default ?? true, ordinal}));
  return JSON.stringify({ok: true, snapshot: {registry_version: version, registry_sha256: hash, profile_id: id,
    public_profile_id: profile.public_profile_id, public_schema: profile.public_schema,
    public_schema_version: profile.public_schema_version, profile_revision: profile.profile_revision,
    categories, metrics, unavailable_metrics, outputs}});
}
