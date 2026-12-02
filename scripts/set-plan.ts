#!/usr/bin/env bun
import { SQL } from "bun";
import {
  PLAN_FEATURE_KEYS,
  PLAN_LIMIT_KEYS,
  type PlanFeatureKey,
  type PlanLimitKey,
  type PlanTier,
} from "../packages/contract/src/plans.ts";

const USAGE = `Usage:
  bun scripts/set-plan.ts --installation <id> [options]

Options:
  --installation <id>         GitHub App installation ID (required)
  --plan <tier>               Plan override: free | plus | pro | business | none
  --limit <key>=<value>       Override a limit (repeatable). Value is a non-negative int or "unlimited".
                              Keys: ${PLAN_LIMIT_KEYS.join(", ")}
  --feature <key>=<bool>      Override a feature (repeatable). Value is true | false.
                              Keys: ${PLAN_FEATURE_KEYS.join(", ")}
  --note <text>               Operator note (e.g. "Acme annual Business deal")
  --expires <iso-timestamp>   Optional override expiration (or "none")
  --by <email>                Operator identifier (default: "cli-script")
  --clear                     Clear all operator overrides for this installation
`;

const findLimitKey = (raw: string): PlanLimitKey | undefined =>
  PLAN_LIMIT_KEYS.find((key) => key === raw);

const findFeatureKey = (raw: string): PlanFeatureKey | undefined =>
  PLAN_FEATURE_KEYS.find((key) => key === raw);

const parseArgs = (argv: ReadonlyArray<string>) => {
  let installationId: number | undefined;
  let planOverride: PlanTier | null | undefined;
  let clear = false;
  let note: string | null | undefined;
  let expiresAt: Date | null | undefined;
  let updatedBy = "cli-script";
  const customLimits: Partial<Record<PlanLimitKey, number | null>> = {};
  const customFeatures: Partial<Record<PlanFeatureKey, boolean>> = {};

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined) {
      continue;
    }
    if (arg === "--help" || arg === "-h") {
      process.stdout.write(USAGE);
      process.exit(0);
    }
    if (arg === "--clear") {
      clear = true;
      continue;
    }
    const next = argv[i + 1];
    if (next === undefined) {
      throw new Error(`Missing value for ${arg}`);
    }
    i++;
    switch (arg) {
      case "--installation": {
        const parsed = Number.parseInt(next, 10);
        if (!Number.isSafeInteger(parsed) || parsed <= 0) {
          throw new Error(`Invalid installation ID: ${next}`);
        }
        installationId = parsed;
        break;
      }
      case "--plan": {
        if (next === "none" || next === "null") {
          planOverride = null;
        } else if (next === "free" || next === "plus" || next === "pro" || next === "business") {
          planOverride = next;
        } else {
          throw new Error(`Invalid plan tier: ${next}`);
        }
        break;
      }
      case "--limit": {
        const [rawKey = "", rawVal = ""] = next.split("=");
        const key = findLimitKey(rawKey);
        if (key === undefined) {
          throw new Error(
            `Unknown limit key "${rawKey}". Expected one of: ${PLAN_LIMIT_KEYS.join(", ")}`,
          );
        }
        if (rawVal === "unlimited" || rawVal === "null" || rawVal === "-1") {
          customLimits[key] = null;
        } else {
          const num = Number.parseInt(rawVal, 10);
          if (!Number.isSafeInteger(num) || num < 0) {
            throw new Error(`Invalid limit value for ${key}: ${rawVal}`);
          }
          customLimits[key] = num;
        }
        break;
      }
      case "--feature": {
        const [rawKey = "", rawVal = ""] = next.split("=");
        const key = findFeatureKey(rawKey);
        if (key === undefined) {
          throw new Error(
            `Unknown feature key "${rawKey}". Expected one of: ${PLAN_FEATURE_KEYS.join(", ")}`,
          );
        }
        if (rawVal === "true") {
          customFeatures[key] = true;
        } else if (rawVal === "false") {
          customFeatures[key] = false;
        } else {
          throw new Error(`Invalid boolean value for ${key}: ${rawVal}`);
        }
        break;
      }
      case "--note":
        note = next === "none" ? null : next;
        break;
      case "--expires":
        if (next === "none" || next === "null") {
          expiresAt = null;
        } else {
          const parsed = new Date(next);
          if (Number.isNaN(parsed.getTime())) {
            throw new Error(`Invalid ISO timestamp: ${next}`);
          }
          expiresAt = parsed;
        }
        break;
      case "--by":
        updatedBy = next;
        break;
      default:
        throw new Error(`Unknown flag: ${arg}`);
    }
  }

  if (installationId === undefined) {
    throw new Error("--installation <id> is required");
  }

  return {
    installationId,
    planOverride,
    clear,
    note,
    expiresAt,
    updatedBy,
    customLimits,
    customFeatures,
  };
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const firstRow = (rows: unknown): Record<string, unknown> | undefined =>
  Array.isArray(rows) && isRecord(rows[0]) ? rows[0] : undefined;

const parseTier = (value: unknown): PlanTier | null =>
  value === "free" || value === "plus" || value === "pro" || value === "business" ? value : null;

const readLimitRecord = (value: unknown): Partial<Record<PlanLimitKey, number | null>> => {
  if (!isRecord(value)) {
    return {};
  }
  const out: Partial<Record<PlanLimitKey, number | null>> = {};
  for (const key of PLAN_LIMIT_KEYS) {
    if (Object.hasOwn(value, key)) {
      const item = value[key];
      if (item === null || typeof item === "number") {
        out[key] = item;
      }
    }
  }
  return out;
};

const readFeatureRecord = (value: unknown): Partial<Record<PlanFeatureKey, boolean>> => {
  if (!isRecord(value)) {
    return {};
  }
  const out: Partial<Record<PlanFeatureKey, boolean>> = {};
  for (const key of PLAN_FEATURE_KEYS) {
    if (typeof value[key] === "boolean") {
      out[key] = value[key];
    }
  }
  return out;
};

const main = async () => {
  const databaseUrl = process.env["DATABASE_URL"];
  if (databaseUrl === undefined || databaseUrl.trim() === "") {
    throw new Error("DATABASE_URL environment variable is required");
  }
  const args = parseArgs(Bun.argv.slice(2));
  const db = new SQL(databaseUrl);

  try {
    const instRaw: unknown = await db`
      SELECT id, account_login FROM installations WHERE id = ${args.installationId} LIMIT 1
    `;
    const inst = firstRow(instRaw);
    const accountLogin = typeof inst?.["account_login"] === "string" ? inst["account_login"] : null;
    if (accountLogin === null) {
      throw new Error(`Installation ${args.installationId} not found in database`);
    }

    if (args.clear) {
      await db`
        UPDATE installation_billing
        SET plan_override = NULL,
            custom_features = '{}'::jsonb,
            custom_limits = '{}'::jsonb,
            override_note = NULL,
            override_expires_at = NULL,
            override_updated_by = ${args.updatedBy},
            updated_at = NOW()
        WHERE installation_id = ${args.installationId}
      `;
      process.stdout.write(
        `Cleared plan overrides for ${accountLogin} (#${args.installationId}).\n`,
      );
      return;
    }

    const billingRaw: unknown = await db`
      SELECT plan_override, custom_limits, custom_features, override_note, override_expires_at
      FROM installation_billing
      WHERE installation_id = ${args.installationId}
      LIMIT 1
    `;
    const existing = firstRow(billingRaw);

    const existingLimits = readLimitRecord(existing?.["custom_limits"]);
    const existingFeatures = readFeatureRecord(existing?.["custom_features"]);
    const existingPlan = parseTier(existing?.["plan_override"]);
    const existingNote =
      typeof existing?.["override_note"] === "string" ? existing["override_note"] : null;
    const rawExistingExpires = existing?.["override_expires_at"];
    const existingExpires =
      rawExistingExpires instanceof Date
        ? rawExistingExpires
        : typeof rawExistingExpires === "string"
          ? new Date(rawExistingExpires)
          : null;

    const mergedLimits = { ...existingLimits, ...args.customLimits };
    const mergedFeatures = { ...existingFeatures, ...args.customFeatures };
    const nextPlan = args.planOverride === undefined ? existingPlan : args.planOverride;
    const nextNote = args.note === undefined ? existingNote : args.note;
    const nextExpires = args.expiresAt === undefined ? existingExpires : args.expiresAt;
    const limitsJson = JSON.stringify(mergedLimits);
    const featuresJson = JSON.stringify(mergedFeatures);

    await db`
      INSERT INTO installation_billing (
        installation_id,
        plan_override,
        custom_limits,
        custom_features,
        override_note,
        override_expires_at,
        override_updated_by
      )
      VALUES (
        ${args.installationId},
        ${nextPlan},
        ${limitsJson}::jsonb,
        ${featuresJson}::jsonb,
        ${nextNote},
        ${nextExpires},
        ${args.updatedBy}
      )
      ON CONFLICT (installation_id) DO UPDATE SET
        plan_override = EXCLUDED.plan_override,
        custom_limits = EXCLUDED.custom_limits,
        custom_features = EXCLUDED.custom_features,
        override_note = EXCLUDED.override_note,
        override_expires_at = EXCLUDED.override_expires_at,
        override_updated_by = EXCLUDED.override_updated_by,
        updated_at = NOW()
    `;

    process.stdout.write(
      `${JSON.stringify(
        {
          installationId: args.installationId,
          accountLogin,
          planOverride: nextPlan,
          customLimits: mergedLimits,
          customFeatures: mergedFeatures,
          overrideNote: nextNote,
          overrideExpiresAt: nextExpires?.toISOString() ?? null,
          updatedBy: args.updatedBy,
        },
        null,
        2,
      )}\n`,
    );
  } finally {
    await db.close();
  }
};

try {
  await main();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`Error: ${message}\n`);
  process.exit(1);
}
