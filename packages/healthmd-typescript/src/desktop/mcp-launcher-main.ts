#!/usr/bin/env node
import { previewPackageVersion } from "../generated/cli-mcp-launcher.js";
import { runDesktopCli } from "./host.js";
import { runMcpCompatibilityLauncher } from "./internal/mcp-launcher.js";
import { presentationForEnvironment } from "./internal/structured-presentation.js";

declare const process: {
  readonly argv: string[];
  readonly stdout: { readonly isTTY?: boolean; write(value: string): unknown };
  readonly stderr: { write(value: string): unknown };
  readonly env: Readonly<Record<string, string | undefined>>;
  exitCode: number | undefined;
};

void runMcpCompatibilityLauncher(process.argv.slice(2), previewPackageVersion, {
  stdout: process.stdout,
  stderr: process.stderr,
  presentation: presentationForEnvironment(process.env, process.stdout.isTTY === true),
}, runDesktopCli).then(code => { process.exitCode = code; });
