#!/usr/bin/env node
import { runOfflineSchemaCli } from "./schema-host.js";

// Node authority stays in the executable entrypoint. The command handler receives
// only arguments and standard streams; native capabilities require explicit ports.
declare const process: {
  readonly argv: string[];
  readonly stdout: { write(value: string): unknown };
  readonly stderr: { write(value: string): unknown };
  exitCode: number | undefined;
};

process.exitCode = runOfflineSchemaCli(process.argv.slice(2), {
  stdout: process.stdout,
  stderr: process.stderr,
});
