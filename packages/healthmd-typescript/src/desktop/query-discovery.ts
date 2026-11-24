import { dataCatalog } from "../generated/data-catalog.js";
import { directCatalog } from "../generated/direct-catalog.js";

// The Rust registry's OperationKind::Query order includes the three Agent Data queries.
const operationNames = [
  "healthmd_metric_chart",
  "healthmd_sleep_sessions",
  "healthmd_training_alignment",
  "healthmd_workouts",
  "healthmd_coverage",
  "healthmd_compare_periods",
  "healthmd_training_evidence",
  "healthmd_query",
  "healthmd_evidence_packet",
  "healthmd_data_records",
  "healthmd_data_record_read",
  "healthmd_data_artifact_read",
] as const;

const declared: readonly { readonly name: string; readonly title?: string; readonly description: string }[] =
  [...directCatalog, ...dataCatalog];

const definitions = operationNames.map(name => {
  const tool = declared.find(candidate => candidate.name === name);
  if (tool?.title === undefined) throw new Error(`Missing query discovery declaration: ${name}`);
  return { name, title: tool.title, description: tool.description };
});

export function isQueryOperation(name: string): boolean {
  return definitions.some(operation => operation.name === name);
}

export function isDirectQueryOperation(name: string): boolean {
  return isQueryOperation(name) && directCatalog.some(tool => tool.name === name);
}

/** Local catalog guidance, also embedded in the native parser failure. */
export function queryCatalogGuidance() {
  return {
    schema: 'healthmd.cli_guidance', schema_version: 1, status: 'guidance', command: 'healthmd query',
    recognized_operation: false as const,
    message: 'Choose one fixed typed query operation. No device was contacted.',
    request_sent: false,
    platform_note: 'Typed query execution currently requires a compatible foreground iPhone; operation discovery is local and works without pairing.',
    required: [
      {argument: '<OPERATION>', description: 'One fixed operation name from available_operations.'},
      {argument: '--arguments <JSON>', description: "One JSON object satisfying that operation's input schema. Omit it after selecting an operation to inspect the exact schema and examples."},
    ],
    available_operations: definitions.map(value => ({...value,
      inspect_command: `healthmd query ${value.name}`,
      schema_command: `healthmd mcp schema ${value.name}`,
    })),
    next_actions: [
      {command: 'healthmd query healthmd_sleep_sessions', description: "Inspect the sleep operation's required arguments, full schema, and examples."},
      {command: 'healthmd mcp schema', description: 'Print the complete fixed operation catalog.'},
      {command: 'healthmd query --help', description: 'Read CLI quoting and timeout guidance.'},
    ],
  };
}

/** Local catalog or operation schema guidance. */
export function queryDiscovery(requestedOperation?: string) {
  const operation = definitions.find(candidate => candidate.name === requestedOperation);
  if (operation === undefined) return queryCatalogGuidance();
  // Rust intentionally looks up LocalDirect here, even for Agent Data query names.
  // Those definitions therefore receive the generic object fallback, not DataReadOnly schemas.
  const tools: readonly Readonly<{name: string; inputSchema: Readonly<Record<string, unknown>>}>[] = directCatalog;
  const inputSchema: Readonly<Record<string, unknown>> = tools.find(candidate => candidate.name === operation.name)?.inputSchema ?? {type: 'object'};
  const examples = Array.isArray(inputSchema.examples) ? inputSchema.examples.map((arguments_: unknown) => ({
    arguments: arguments_,
    // The generated declaration preserves serde_json::Value's ordered object keys.
    argv: ['healthmd', 'query', operation.name, '--arguments', JSON.stringify(arguments_)],
  })) : [];
  return {
    schema: 'healthmd.cli_guidance', schema_version: 1, status: 'guidance',
    command: `healthmd query ${operation.name}`, recognized_operation: true as const,
    message: 'Supply --arguments with one JSON object matching input_schema. No device was contacted.',
    request_sent: false,
    platform_note: 'Typed query execution currently requires a compatible foreground iPhone; this schema inspection is local and works without pairing.',
    operation, required: [{argument: '--arguments <JSON>', description: 'One JSON object matching input_schema.'}],
    optional: [
      {argument: '--timeout <SECONDS>', default: 1200, minimum: 1, maximum: 3600},
      {argument: '--wake-timeout <SECONDS>', default: 120, minimum: 0, maximum: 3600},
    ],
    input_schema: inputSchema, examples,
    next_actions: [
      {command: `healthmd mcp schema ${operation.name}`, description: 'Print the same full operation declaration independently.'},
      {command: 'healthmd query', description: 'Return to the fixed typed query operation catalog.'},
    ],
  };
}
