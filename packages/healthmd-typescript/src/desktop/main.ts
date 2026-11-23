#!/usr/bin/env node
import { runDesktopCli } from "./host.js";
import { presentationForEnvironment } from "./internal/structured-presentation.js";
import { previewPackageVersion } from "../generated/cli-mcp-launcher.js";

// Node authority stays in the executable entrypoint. The command handler receives
// only arguments and standard streams; native capabilities require explicit ports.
declare const process: {
  readonly argv: string[];
  readonly stdout: { readonly isTTY?: boolean; write(value: string): unknown };
  readonly stderr: { write(value: string): unknown };
  readonly env: Readonly<Record<string, string | undefined>>;
  exitCode: number | undefined;
};

const args = process.argv.slice(2);
if (args.length === 1 && (args[0] === "--version" || args[0] === "-V")) {
  process.stdout.write(`healthmd-js-preview ${previewPackageVersion}\n`);
} else {
  void runDesktopCli(args, {
    stdout: process.stdout,
    stderr: process.stderr,
    presentation: presentationForEnvironment(process.env, process.stdout.isTTY === true),
  }).then(code => { process.exitCode = code; });
}
