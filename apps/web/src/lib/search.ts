import { AgentRunKind } from "@cucabot/contract";
import { Effect, Schema } from "effect";

const withDefault = <S extends Schema.Top>(schema: S, value: S["Encoded"]) =>
  schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

export const DAY_RANGES = [7, 14, 30, 90] as const;
export const DayRange = Schema.Literals(DAY_RANGES);
export type DayRange = typeof DayRange.Type;

/** Global `?repo=` scope shared by every page inside an installation (omitted = All repositories). */
export const ScopeSearch = Schema.toStandardSchemaV1(
  Schema.Struct({ repo: Schema.optionalKey(Schema.Number) }),
);

/** Models page: scope plus the outcome a connect callback redirects back with. */
export const ModelsSearch = Schema.toStandardSchemaV1(
  Schema.Struct({
    repo: Schema.optionalKey(Schema.Number),
    connected: Schema.optionalKey(Schema.String),
    connect_error: Schema.optionalKey(Schema.String),
  }),
);

/** `?days=` on analytics pages (Optibot-style global period filter). */
export const OverviewSearch = Schema.toStandardSchemaV1(
  Schema.Struct({
    days: withDefault(DayRange, 30),
    repo: Schema.optionalKey(Schema.Number),
  }),
);

export const ActivitySearch = Schema.toStandardSchemaV1(
  Schema.Struct({
    kind: Schema.optionalKey(AgentRunKind),
    repo: Schema.optionalKey(Schema.Number),
  }),
);

export const MemoryTab = Schema.Literals(["active", "pending", "archived"]);
export type MemoryTab = typeof MemoryTab.Type;

export const MemorySearch = Schema.toStandardSchemaV1(
  Schema.Struct({
    tab: withDefault(MemoryTab, "active"),
    repo: Schema.optionalKey(Schema.Number),
  }),
);

export const LoginSearch = Schema.toStandardSchemaV1(
  Schema.Struct({
    redirect: Schema.optionalKey(Schema.String),
    // A callback started before the fix can contain both the old marker and the provider error.
    error: Schema.optionalKey(Schema.Union([Schema.String, Schema.Array(Schema.String)])),
  }),
);

export const CliAuthSearch = Schema.toStandardSchemaV1(
  Schema.Struct({
    port: Schema.optionalKey(Schema.Number),
    state: Schema.optionalKey(Schema.String),
    host: Schema.optionalKey(Schema.String),
  }),
);
