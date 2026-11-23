import { firstSentence, terminalPresentation, writeCliError } from "./internal/structured-presentation.js";
import { writeDesktopJson, type DesktopOutput } from "./json.js";
import { queryDiscovery } from "./query-discovery.js";
import { prepareQueryInvocation } from "./query-invocation-error.js";
import { parseOfflineQuery } from "./query-parse-error.js";
import { runBoundDirectQuery } from "./internal/direct-query-dispatch.js";

function shellQuote(value: string): string {
  return /^[\w.\/<>:|\-]*$/u.test(value) ? value : "'" + value.replaceAll("'", "'\\''") + "'";
}

function renderDiscovery(document: ReturnType<typeof queryDiscovery>, presentation: DesktopOutput["presentation"]): string {
  const { lines, wrap, heading, section, schemaArguments, finish } = terminalPresentation(presentation);
  if (!document.recognized_operation) {
    heading("Available health queries");
    wrap(document.platform_note);
    for (const tool of document.available_operations) {
      lines.push("  " + tool.name);
      wrap(tool.title, 4);
      wrap(firstSentence(tool.description), 4);
      lines.push("");
    }
    section("Inspect a query");
    lines.push("  healthmd query healthmd_sleep_sessions");
    section("Machine-readable catalog");
    lines.push("  healthmd query --json");
  } else {
    const { operation, examples, input_schema: inputSchema } = document;
    heading(operation.title);
    lines.push("Operation: " + operation.name);
    wrap(operation.description);
    schemaArguments(inputSchema);
    section("Examples");
    for (const example of examples.slice(0, 3)) {
      lines.push("  $ " + example.argv.map(shellQuote).join(" "));
    }
    section("Full JSON Schema");
    lines.push(`  healthmd query ${operation.name} --json`);
  }
  return finish();
}

/** Render local guidance or dispatch through an explicitly bound native query capability. */
export async function runDesktopQuery(
  arguments_: readonly string[], output: DesktopOutput, isTerminal: boolean,
  binding: () => PropertyDescriptor | undefined,
): Promise<0 | 1 | 2 | undefined> {
  const argv = [...arguments_];
  const parsed = parseOfflineQuery(argv);
  if (parsed === undefined) return;
  const human = !parsed.json && (parsed.human || isTerminal);
  if (parsed.kind === "error") {
    if (human) writeCliError(parsed.document, output);
    else writeDesktopJson(parsed.document, output);
    return 2;
  }
  if (parsed.kind === "invocation") {
    const prepared = await prepareQueryInvocation(parsed);
    if (prepared.failure !== undefined) {
      if (human) writeCliError(prepared.failure, output);
      else writeDesktopJson(prepared.failure, output);
      return 1;
    }
    if (!human) {
      const capability = binding();
      if (capability !== undefined && (!Object.hasOwn(capability, "value") || capability.value !== undefined)) {
        return runBoundDirectQuery(capability, argv, prepared.invocation, prepared.wakeSeconds, output);
      }
    }
    return;
  }
  const document = queryDiscovery(parsed.operation);
  if (human) {
    output.stdout.write(renderDiscovery(document, output.presentation));
  } else {
    writeDesktopJson(document, output);
  }
  return 0;
}
