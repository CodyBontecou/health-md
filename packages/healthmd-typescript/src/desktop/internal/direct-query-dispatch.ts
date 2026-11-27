import type { JsonValue } from "../../encoding/types.js";
import { executeQueryPages } from "../../operations/internal/query-pages.js";
import { AgentDataCatalogFailure } from "../../operations/internal/agent-data.js";
import type { normalizeQueryInvocation } from "../../operations/internal/query-invocation.js";
import { writeDesktopJson, type DesktopOutput } from "../json.js";
import { canonical, dataFields, ownedBytes, prettyNativePage, readNativeQueryPage, sameBytes } from "./native-query.js";
import { renderDocumentPresentation } from "./document-presentation.js";
import { writeCliError } from "./structured-presentation.js";

type Normalized = Extract<ReturnType<typeof normalizeQueryInvocation>, { ok: true }>["invocation"];
type Reason = "backend" | "source_unavailable" | "wait_cancelled" | "initialization";
export interface NativeDesktopQueryCapability {
  readonly schema: "healthmd.native_desktop_query";
  readonly schemaVersion: 1;
  /** Exact argv already admitted by the owner, including device, port and wait policy. */
  readonly argv: readonly string[];
  queryValidatedPage(queryJsonUtf8: Uint8Array, detailLevel: Normalized["detailLevel"]): Promise<unknown>;
}

const maximumPacketBytes = 2 * 1_024 * 1_024;

function field(value: JsonValue | undefined, name: string): JsonValue | undefined {
  if (value?.kind === "object") {
    for (let index = value.entries.length - 1; index >= 0; index--) {
      const entry = value.entries[index]!;
      if (entry.key === name) return entry.value;
    }
  }
}
function string(value: JsonValue | undefined): string | undefined {
  return value?.kind === "string" ? value.value : undefined;
}

function samePeriod(actual: JsonValue | undefined, expected: JsonValue | undefined): boolean {
  return ["start_date", "end_date"].every(key => {
    const date = string(field(expected, key));
    return date !== undefined && string(field(actual, key)) === date;
  });
}

/** Bind a native comparison page to the ordered operands and aggregations of its request. */
function checkPeriodComparisonPage(query: Normalized["query"], page: JsonValue): void {
  const operation = field(query, "operation");
  if (string(field(operation, "type")) !== "period_comparison") return;
  const aggregations = field(operation, "aggregations");
  const items = field(page, "items");
  if (aggregations?.kind !== "array" || items?.kind !== "array") throw Error();
  for (const item of items.items) {
    const comparison = field(item, "comparison");
    const metric = string(field(comparison, "metric_id"));
    const aggregation = field(comparison, "aggregation");
    const kind = string(field(aggregation, "kind"));
    if (string(field(item, "type")) !== "comparison" ||
        !samePeriod(field(comparison, "first_range"), field(operation, "first")) ||
        !samePeriod(field(comparison, "second_range"), field(operation, "second")) ||
        metric === undefined || string(field(aggregation, "metric_id")) !== metric ||
        kind === undefined || !aggregations.items.some(descriptor =>
          string(field(descriptor, "metric_id")) === metric && string(field(descriptor, "kind")) === kind)) {
      throw Error();
    }
  }
}

function setCursor(query: Normalized["query"], cursor: string): Normalized["query"] {
  const page = field(query, "page");
  if (page !== undefined && page.kind !== "null" && page.kind !== "object") throw Error();
  return {
    kind: "object", entries: [
      ...query.entries.filter(entry => entry.key !== "page"),
      { key: "page", value: {
        kind: "object", entries: [
          ...(page?.kind === "object" ? page.entries.filter(entry => entry.key !== "cursor") : []),
          { key: "cursor", value: { kind: "string", value: cursor } },
        ],
      } },
    ],
  };
}

class NativeFailure extends Error {
  constructor(readonly reason: Reason, message: string) { super(message); }
}

function fail(output: DesktopOutput, reason: Reason, message: string, wakeSeconds: number, human: boolean): 1 {
  const help = { command: "healthmd query --help", description: "Review accepted arguments and examples." };
  const status = { command: "healthmd status", description: "Check direct mobile readiness before retrying." };
  const error = ({
    backend: "healthmd_query_failed",
    source_unavailable: "direct_source_unavailable",
    wait_cancelled: "request_cancelled",
    initialization: "direct_initialization_failed",
  })[reason];
  const next = reason === "initialization" ? [
    { command: "healthmd direct devices", description: "Recheck the native credential store and current trust state before retrying a mutation." },
    { command: "healthmd --help", description: "See the platform credential-store recovery guidance." },
  ] : reason === "wait_cancelled" ? [status, help] : [
    { action: "Keep Health.md open in the foreground on the paired mobile source." },
    { command: "healthmd status", description: "Check pairing, transport, protected-data, and source readiness." },
    { command: "healthmd direct devices", description: "Inspect local pairing and select a device explicitly when needed." },
  ];
  const document = {
    schema: "healthmd.cli_error", schema_version: 1, status: "failure",
    command: "healthmd query", help_command: help.command, error, message, next_actions: next,
    ...(reason === "source_unavailable" ? { wake_window_seconds: wakeSeconds } : {}),
  };
  if (human) writeCliError(document, output);
  else writeDesktopJson(document, output);
  return 1;
}

function assertArgv(expected: unknown, actual: readonly string[]) {
  if (!Array.isArray(expected) || !Object.isFrozen(expected) || expected.length !== actual.length) throw Error();
  for (const [i, word] of actual.entries()) {
    const descriptor = Object.getOwnPropertyDescriptor(expected, i);
    if (descriptor === undefined || !Object.hasOwn(descriptor, "value") || descriptor.value !== word) throw Error();
  }
}

export async function runBoundDirectQuery(
  binding: PropertyDescriptor, argv: readonly string[], invocation: Normalized,
  wakeSeconds: number, output: DesktopOutput, human: boolean,
): Promise<0 | 1> {
  try {
    if (!Object.hasOwn(binding, "value")) throw Error();
    const capability = binding.value;
    const owner = dataFields(capability, ["schema", "schemaVersion", "argv", "queryValidatedPage"]);
    if (!Object.isFrozen(capability) || owner.schema !== "healthmd.native_desktop_query" ||
        owner.schemaVersion !== 1 || typeof owner.queryValidatedPage !== "function") throw Error();
    assertArgv(owner.argv, argv);

    const queryValidatedPage = owner.queryValidatedPage;
    const initialCursor = string(field(field(invocation.query, "page"), "cursor")) ?? null;
    const disclosures = new WeakMap<JsonValue, string>();
    const response = await executeQueryPages(initialCursor, async cursor => {
      const query = cursor === null || cursor === initialCursor ? invocation.query : setCursor(invocation.query, cursor);
      const encoded = await canonical(query);
      let raw: unknown;
      try {
        raw = await Reflect.apply(queryValidatedPage, capability,
          [new Uint8Array(encoded), invocation.detailLevel]);
      } catch {
        throw Error();
      }
      const schema = raw !== null && typeof raw === "object" ? Object.getOwnPropertyDescriptor(raw, "schema")?.value : undefined;
      if (schema === "healthmd.native_desktop_query_failure") {
        const reply = dataFields(raw, ["schema", "schemaVersion", "queryJsonUtf8", "reason", "message"]);
        if (reply.schemaVersion !== 1 || !sameBytes(ownedBytes(reply.queryJsonUtf8, encoded.length), encoded) ||
            (reply.reason !== "backend" && reply.reason !== "source_unavailable" &&
            reply.reason !== "wait_cancelled" && reply.reason !== "initialization") ||
            typeof reply.message !== "string") throw Error();
        throw new NativeFailure(reply.reason, reply.message);
      }
      const { page, historyDisclosure } = await readNativeQueryPage(raw, encoded, maximumPacketBytes, true);
      checkPeriodComparisonPage(query, page);
      if (historyDisclosure !== undefined) disclosures.set(page, historyDisclosure);
      return page;
    }, invocation.allPages);
    output.stdout.write(human
      ? renderDocumentPresentation(response, output.presentation, page => disclosures.get(page))
      : await prettyNativePage(response));
    return 0;
  } catch (error) {
    if (error instanceof NativeFailure) return fail(output, error.reason, error.message, wakeSeconds, human);
    if (error instanceof AgentDataCatalogFailure) return fail(output, "backend", error.message, wakeSeconds, human);
    output.stderr.write("healthmd: private native query unavailable\n");
    return 1;
  }
}
