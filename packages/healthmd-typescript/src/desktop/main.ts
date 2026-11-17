#!/usr/bin/env node
import { runDesktopCli } from "./host.js";

// Node authority stays in the executable entrypoint. The command handler receives
// only arguments and standard streams; native capabilities require explicit ports.
declare const process: {
  readonly argv: string[];
  readonly stdout: { write(value: string): unknown };
  readonly stderr: { write(value: string): unknown };
  exitCode: number | undefined;
};

void runDesktopCli(process.argv.slice(2), {
  stdout: process.stdout,
  stderr: process.stderr,
}).then(code => { process.exitCode = code; });
