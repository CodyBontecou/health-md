#!/usr/bin/env node
import { runDesktopCli } from "./host.js";

// Node authority stays in the executable entrypoint. The command handler receives
// only arguments and standard streams; native capabilities require explicit ports.
declare const process: {
  readonly argv: string[];
  readonly stdout: { readonly isTTY?: boolean; write(value: string): unknown };
  readonly stderr: { write(value: string): unknown };
  readonly env: Readonly<Record<string, string | undefined>>;
  exitCode: number | undefined;
};

void runDesktopCli(process.argv.slice(2), {
  stdout: process.stdout,
  stderr: process.stderr,
  presentation: {
    ...(process.env.COLUMNS !== undefined ? { columns: process.env.COLUMNS } : {}),
    color: process.stdout.isTTY === true && process.env.NO_COLOR === undefined &&
      process.env.CLICOLOR !== "0" && process.env.TERM !== "dumb",
  },
}).then(code => { process.exitCode = code; });
