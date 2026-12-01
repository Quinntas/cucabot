#!/usr/bin/env bun
import { runCli } from "@cucabot/cli-core";

try {
  const code = await runCli(Bun.argv.slice(2));
  process.exit(code);
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`Error: ${message}\n`);
  process.exit(1);
}
