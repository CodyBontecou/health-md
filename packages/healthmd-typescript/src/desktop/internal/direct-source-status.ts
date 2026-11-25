import { losslessJson } from "../../encoding/json.js";
import { encodeUtf8 } from "../../encoding/utf8.js";
import { serializeDesktopJson, writeDesktopJson, type DesktopOutput } from "../json.js";
import { renderDocumentPresentation } from "./document-presentation.js";
import { dataFields } from "./native-query.js";

export interface NativeDirectSourceStatus {
  readonly schema: "healthmd.native_direct_source_status";
  readonly schemaVersion: 1;
  /** Native binds the invocation and settles authenticated source and wake state. */
  readonly argv: readonly string[];
  readBoundSourceStatus(): Promise<unknown>;
}

const products = new Set(["android_provider_native_snapshot_v1", "generated_files_v1", "android_daily_records_v1"]);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const sourceFields = ["platform", "name", "appActive", "protectedDataAvailable", "activeJobId"];

function invalid(): never {
  throw new Error("Invalid native source status.");
}

function ownElement(array: readonly unknown[], index: number): unknown {
  const element = Object.getOwnPropertyDescriptor(array, index);
  return element && Object.hasOwn(element, "value") ? element.value : invalid();
}

function text(value: unknown, maximum: number) {
  if (typeof value !== "string" || value.length > maximum ||
      /^[\p{White_Space}]*$/u.test(value) || /\p{Cc}/u.test(value)) return invalid();
  const bytes = encodeUtf8(value);
  return bytes && bytes.length <= maximum ? value : invalid();
}

function id(value: unknown) {
  return typeof value === "string" && uuid.test(value) ? value : invalid();
}

function flag(value: unknown) {
  return typeof value === "boolean" ? value : invalid();
}

function availableProducts(value: unknown) {
  if (!Array.isArray(value)) return invalid();
  const length = Object.getOwnPropertyDescriptor(value, "length")?.value as unknown;
  if (typeof length !== "number" || !Number.isInteger(length) || length < 0 || length > 32 ||
      Reflect.ownKeys(value).length !== length + 1) return invalid();
  return Array.from({ length }, (_, index) => {
    const product = ownElement(value, index);
    return typeof product === "string" && products.has(product) ? product : invalid();
  });
}

function statusDocument(reply: unknown) {
  const view = dataFields(reply, ["installationId", "port", "protocolVersion", "wakeEnrolled", "source"]);
  if (view.source === null || typeof view.source !== "object") return invalid();
  const platform: unknown = Object.getOwnPropertyDescriptor(view.source, "platform")?.value;
  if (!((platform === "ios" && view.protocolVersion === 1) ||
      (platform === "android" && view.protocolVersion === 2))) return invalid();
  const port = view.port;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65_535) return invalid();
  const enrolled = flag(view.wakeEnrolled);
  const fields = dataFields(view.source, platform === "ios"
    ? [...sourceFields, "canTriggerExports", "canTriggerRawExports"]
    : [...sourceFields, "appVersion", "exportInProgress", "availableProducts"]);
  if (fields.platform !== platform) return invalid();
  const common = {
    connected: true, platform, name: text(fields.name, 128),
    app_active: flag(fields.appActive), protected_data_available: flag(fields.protectedDataAvailable),
    active_job_id: fields.activeJobId === null ? null : id(fields.activeJobId),
  };
  const source = platform === "ios" ? {
    ...common,
    can_trigger_exports: flag(fields.canTriggerExports),
    can_trigger_raw_exports: flag(fields.canTriggerRawExports),
    message: "Authenticated iPhone readiness received.",
  } : {
    ...common,
    app_version: text(fields.appVersion, 64),
    export_in_progress: flag(fields.exportInProgress),
    available_products: availableProducts(fields.availableProducts),
    message: "Authenticated Android readiness received.",
  };
  return {
    source, iphone: platform === "ios" ? source : null, active_export: null,
    wake_window: {
      enabled: true, timeout_seconds: 120,
      enrollment: enrolled ? { mode: "enrolled", state: "available" } : { mode: "wait_only", state: "unavailable" },
    },
    direct_cli: {
      paired: true, transport: "manual-ip", installation_id: id(view.installationId), port,
      service_type: null, protocol_version: view.protocolVersion,
    },
  };
}

export async function runBoundDirectSourceStatus(
  capabilities: object, argv: readonly string[], output: DesktopOutput, human: boolean,
): Promise<0 | 1 | undefined> {
  try {
    const binding = Object.getOwnPropertyDescriptor(capabilities, "directSourceStatus");
    if (binding === undefined) return;
    if (!Object.hasOwn(binding, "value")) return invalid();
    const owner: unknown = binding.value;
    if (owner === undefined) return;
    const fields = dataFields(owner, ["schema", "schemaVersion", "argv", "readBoundSourceStatus"]);
    const expected = fields.argv;
    if (!Object.isFrozen(owner) || fields.schema !== "healthmd.native_direct_source_status" ||
        fields.schemaVersion !== 1 || typeof fields.readBoundSourceStatus !== "function" ||
        !Array.isArray(expected) || !Object.isFrozen(expected) || expected.length !== argv.length ||
        argv.some((token, index) => token !== ownElement(expected, index))) return invalid();
    const reply: unknown = await Reflect.apply(fields.readBoundSourceStatus, owner, []);
    const document = statusDocument(reply);
    if (human) {
      const bytes = encodeUtf8(serializeDesktopJson(document))!;
      const parsed = await losslessJson.parse(bytes, { maximumBytes: bytes.length, yieldToHost: async () => {} });
      if (!parsed.ok) return invalid();
      output.stdout.write(renderDocumentPresentation(parsed.value, output.presentation));
    } else writeDesktopJson(document, output);
    return 0;
  } catch {
    output.stderr.write("healthmd: private native source status unavailable\n");
    return 1;
  }
}
