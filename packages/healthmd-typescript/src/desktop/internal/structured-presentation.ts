import { serializeDesktopJson, type DesktopOutput } from "../json.js";

export type PresentationSchema = Readonly<{
  properties?: Readonly<Record<string, Property>>;
  required?: readonly string[];
}>;
type Property = Readonly<{
  type?: string | readonly string[];
  enum?: readonly unknown[];
  oneOf?: unknown;
  description?: string;
  default?: unknown;
}>;

export function firstSentence(description: string): string {
  const end = description.indexOf(". ");
  return end < 0 ? description : description.slice(0, end + 1);
}

export function presentationForEnvironment(
  env: Readonly<Record<string, string | undefined>>, isTTY: boolean,
): NonNullable<DesktopOutput["presentation"]> {
  return {
    ...(env.COLUMNS !== undefined ? { columns: env.COLUMNS } : {}),
    color: isTTY && env.NO_COLOR === undefined && env.CLICOLOR !== "0" && env.TERM !== "dumb",
  };
}

export function shellQuote(value: string): string {
  return /^[\w.\/<>:|\-]*$/u.test(value) ? value : "'" + value.replaceAll("'", "'\\''") + "'";
}

function inline(value: unknown): string {
  if (value === null) return "None";
  if (value === true) return "Yes";
  if (value === false) return "No";
  if (Array.isArray(value)) return value.map(inline).join(", ");
  return typeof value === "object" ? serializeDesktopJson(value) : String(value);
}

function describeType(property: Property): string | undefined {
  if (property.enum) return property.enum.map(inline).join(" | ");
  if (typeof property.type === "string") return property.type;
  if (property.type) return property.type.join(" | ");
  if (Object.hasOwn(property, "oneOf")) return "object";
}

type TitleStyle = "success" | "warning" | "error";

export function presentationLabel(value: string): string {
  const text = value.split(/[_-]+/u).filter(Boolean).join(" ");
  const initial = [...text][0];
  return initial === undefined ? "" : initial.toUpperCase() + text.slice(initial.length);
}

function colorize(lines: readonly string[], title?: TitleStyle): string {
  return lines.map((line, index) => {
    const previous = lines[index - 1];
    const next = lines[index + 1];
    const trimmed = line.replace(/^\p{White_Space}+/u, "");
    let style: string | undefined;
    if (index === 0) style = "\x1b[1m\x1b[" + (
      title === "error" ? "91m" : title === "success" ? "92m" : title === "warning" ? "93m" : "96m"
    );
    else if (index === 1 && /^=+$/u.test(line)) style = "\x1b[2m\x1b[90m";
    else if (line && previous === "" && next && /^\p{White_Space}/u.test(next) && !/^\p{White_Space}/u.test(line)) style = "\x1b[1m\x1b[94m";
    else if (trimmed.startsWith("$ ") || (line.startsWith("  ") && trimmed.startsWith("healthmd "))) style = "\x1b[92m";
    else if (line.startsWith("  ") && trimmed.startsWith("healthmd_")) style = "\x1b[96m";
    return style ? style + line + "\x1b[0m" : line;
  }).join("\n");
}

export function terminalPresentation(presentation: DesktopOutput["presentation"]) {
  const text = presentation?.columns ?? "";
  // The supported native desktop targets parse COLUMNS as a 64-bit usize.
  const width = /^\+?[0-9]+$/u.test(text) ? BigInt(text) : 0n;
  const columns = width >= 40n && width <= 18_446_744_073_709_551_615n ? Number(width) : 100;
  const lines: string[] = [];
  function wrap(text: string | undefined, indent = 0) {
    if (!text) return;
    let line = "";
    const wrapWidth = Math.max(30, columns - indent);
    for (const word of text.split(/\p{White_Space}+/u).filter(Boolean)) {
      if (line && [...line].length + 1 + [...word].length > wrapWidth) {
        lines.push(" ".repeat(indent) + line);
        line = "";
      }
      line += (line ? " " : "") + word;
    }
    if (line) lines.push(" ".repeat(indent) + line);
  }
  function heading(title: string) {
    lines.push(title, "=".repeat(Math.min(72, [...title].length)), "");
  }
  function section(title: string) {
    if (lines.at(-1) !== "") lines.push("");
    lines.push(title);
  }
  function schemaArguments(schema: PresentationSchema | undefined) {
    if (!schema?.properties) return;
    section("Arguments");
    for (const key of Object.keys(schema.properties).sort()) {
      const property = schema.properties[key]!;
      const kind = describeType(property);
      lines.push("  " + key + (schema.required?.includes(key) ? " (required)" : "") + (kind === undefined ? "" : "  " + kind));
      wrap(property.description, 4);
      if (Object.hasOwn(property, "default")) wrap("Default: " + inline(property.default), 4);
    }
  }
  function finish(error = false, document?: { readonly titleStyle?: TitleStyle | undefined }) {
    if (document === undefined) {
      return (presentation?.color ? colorize(lines, error ? "error" : undefined) : lines.join("\n")) + "\n";
    }
    const content = (lines.join("\n") + "\n").replace(/\n+$/u, "\n");
    if (!presentation?.color) return content;
    return colorize(content.split(/\r?\n/u).slice(0, -1), document.titleStyle) + "\n";
  }
  return { lines, wrap, heading, section, schemaArguments, finish };
}

export function writeCliError(
  document: Readonly<{
    command: string;
    help_command: string;
    error: string;
    message: string;
    accepted_arguments?: readonly string[];
    next_actions: readonly { command?: string; command_template?: string; action?: string; description?: string }[];
  }>,
  output: DesktopOutput,
): void {
  const { lines, wrap, heading, section, finish } = terminalPresentation(output.presentation);
  heading("Error: " + presentationLabel(document.error));
  wrap(document.message);
  lines.push("Code: " + document.error);
  if (document.accepted_arguments?.length) {
    section("Accepted arguments");
    for (const argument of document.accepted_arguments) wrap("- " + argument, 2);
  }
  if (document.next_actions.length) {
    section("Next steps");
    for (const action of document.next_actions) {
      wrap(action.command ?? action.command_template ?? action.action, 2);
      wrap(action.description, 4);
    }
  }
  section("Help");
  lines.push("  " + document.help_command);
  section("Machine-readable output");
  lines.push("  " + document.command + " --json");
  output.stdout.write(finish(true));
}

type Action = { readonly command: string; readonly description: string };
type GuidanceArgument = {
  readonly argument?: string;
  readonly name?: string;
  readonly description?: string;
  readonly default?: number;
};
type Guidance = {
  readonly command: string;
  readonly description?: string;
  readonly platform_note?: string;
  readonly message: string;
  readonly available_commands?: readonly Action[];
  readonly missing?: readonly GuidanceArgument[];
  readonly required?: readonly GuidanceArgument[];
  readonly required_choices?: readonly {
    readonly name: string;
    readonly exactly_one_of?: readonly string[];
    readonly one_or_more_of?: readonly string[];
  }[];
  readonly modes?: readonly {
    readonly name: string;
    readonly description: string;
    readonly required: readonly string[];
    readonly options?: readonly string[];
    readonly settings_options?: readonly string[];
    readonly platform_note?: string;
  }[];
  readonly selection_options?: readonly string[];
  readonly output_options?: readonly string[];
  readonly common_options?: readonly GuidanceArgument[];
  readonly object_aliases?: readonly string[];
  readonly before_continuing?: readonly string[];
  readonly examples?: readonly ({ readonly description?: string } & (
    { readonly argv: readonly string[] } | { readonly argv_template: readonly string[] }
  ))[];
  readonly next_actions: readonly Action[];
};

export function renderGuidance(document: Guidance, presentation: DesktopOutput["presentation"]): string {
  const { lines, wrap, heading, section, finish } = terminalPresentation(presentation);
  heading(document.command);
  wrap(document.description);
  wrap(document.message);
  wrap(document.platform_note);
  function actions(label: string, items: readonly Action[]) {
    section(label);
    for (const item of items) {
      wrap(item.command, 2);
      wrap(item.description, 4);
    }
  }
  function argumentsSection(label: string, items: readonly GuidanceArgument[] | undefined) {
    if (!items?.length) return;
    section(label);
    for (const item of items) {
      const name = item.argument ?? item.name;
      wrap(item.default === undefined ? name : name + " (default: " + item.default + ")", 2);
      wrap(item.description, 4);
    }
  }
  function bullets(label: string, items: readonly string[] | undefined) {
    if (!items?.length) return;
    section(label);
    for (const item of items) wrap("- " + item, 2);
  }
  argumentsSection("Missing", document.missing);
  argumentsSection("Required", document.required);
  if (document.required_choices?.length) {
    section("Required choices");
    for (const choice of document.required_choices) {
      wrap(presentationLabel(choice.name), 2);
      const options = [...(choice.exactly_one_of ?? []), ...(choice.one_or_more_of ?? [])];
      for (const option of options) wrap("- " + option, 4);
    }
  }
  if (document.available_commands) actions("Available commands", document.available_commands);
  if (document.modes?.length) {
    section("Modes");
    for (const mode of document.modes) {
      wrap(presentationLabel(mode.name), 2);
      wrap(mode.description, 4);
      lines.push("    Required: " + mode.required.join(", "));
      if (mode.options) wrap("Options: " + mode.options.join(", "), 4);
      if (mode.settings_options) wrap("Settings options: " + mode.settings_options.join(", "), 4);
      wrap(mode.platform_note, 4);
      lines.push("");
    }
  }
  bullets("Selection options", document.selection_options);
  bullets("Output options", document.output_options);
  argumentsSection("Common options", document.common_options);
  bullets("Before continuing", document.before_continuing);
  bullets("Object aliases", document.object_aliases);
  if (document.examples) {
    section("Examples");
    for (const item of document.examples) {
      wrap(item.description, 2);
      const argv = "argv" in item ? item.argv : item.argv_template;
      lines.push("    $ " + argv.map(shellQuote).join(" "));
    }
  }
  actions("Next steps", document.next_actions);
  section("Machine-readable output");
  lines.push("  " + document.command + " --json");
  return finish(false, {});
}
