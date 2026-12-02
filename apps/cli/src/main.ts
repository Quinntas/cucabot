#!/usr/bin/env bun
import { isPlanError, runCli } from "@cucabot/cli-core";

try {
  const code = await runCli(Bun.argv.slice(2));
  process.exit(code);
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`Error: ${message}\n`);
  if (isPlanError(error) && error.planError.billingUrl !== undefined) {
    process.stderr.write(`Manage plan & billing: ${error.planError.billingUrl}\n`);
  }
  process.exit(1);
}
