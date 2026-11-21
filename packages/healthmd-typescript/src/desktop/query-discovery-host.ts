import { firstSentence, terminalPresentation } from "./internal/structured-presentation.js";
import { writeDesktopJson, type DesktopOutput } from "./json.js";
import { queryDiscovery } from "./query-discovery.js";
import { queryArgumentConflict } from "./query-parse-error.js";

const outputFlags = new Set(["--json", "--human"]);

function parseDiscoveryArguments(arguments_: readonly string[]) {
  const rootFlags = new Set<string>();
  const queryFlags = new Set<string>();
  const queryOffset = arguments_.indexOf("query");
  if (queryOffset < 0 || queryOffset > 2) return;
  for (const flag of arguments_.slice(0, queryOffset)) {
    if (!outputFlags.has(flag) || rootFlags.has(flag)) return;
    rootFlags.add(flag);
  }

  let operation: string | undefined;
  for (let index = queryOffset + 1; index < arguments_.length; index++) {
    const argument = arguments_[index]!;
    if (outputFlags.has(argument)) {
      if (queryFlags.has(argument)) return;
      queryFlags.add(argument);
    } else if (argument === "--" && operation === undefined && index + 2 === arguments_.length) {
      operation = arguments_[++index];
    } else if (operation === undefined && !argument.startsWith("-")) {
      operation = argument;
    } else {
      return;
    }
  }
  // Clap conflicts are scoped to one command. Across the two scopes JSON wins.
  return { operation, conflict: rootFlags.size === 2 || queryFlags.size === 2,
    json: rootFlags.has("--json") || queryFlags.has("--json"),
    human: rootFlags.has("--human") || queryFlags.has("--human") };
}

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

/** Render the offline discovery command without obtaining native query capabilities. */
export function runQueryDiscovery(
  arguments_: readonly string[], output: DesktopOutput, isTerminal: boolean,
): 0 | 2 | undefined {
  const parsed = parseDiscoveryArguments(arguments_);
  if (parsed === undefined) return;
  if (parsed.conflict) {
    writeDesktopJson(queryArgumentConflict(parsed.operation), output);
    return 2;
  }
  const document = queryDiscovery(parsed.operation);
  if (!parsed.json && (parsed.human || isTerminal)) {
    output.stdout.write(renderDiscovery(document, output.presentation));
  } else {
    writeDesktopJson(document, output);
  }
  return 0;
}
