import { AgentRunKind } from "@cucabot/contract";
import { Effect, Schema } from "effect";

const withDefault = <S extends Schema.Top>(schema: S, value: S["Encoded"]) =>
  schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

export const DAY_RANGES = [7, 14, 30, 90] as const;
export const DayRange = Schema.Literals(DAY_RANGES);
export type DayRange = typeof DayRange.Type;

/** `?days=` on analytics pages (Optibot-style global period filter). */
export const OverviewSearch = Schema.toStandardSchemaV1(
  Schema.Struct({ days: withDefault(DayRange, 30) }),
);

export const ActivitySearch = Schema.toStandardSchemaV1(
  Schema.Struct({ kind: Schema.optionalKey(AgentRunKind) }),
);

export const MemoryTab = Schema.Literals(["active", "norms", "archived"]);
export type MemoryTab = typeof MemoryTab.Type;

export const MemorySearch = Schema.toStandardSchemaV1(
  Schema.Struct({ tab: withDefault(MemoryTab, "active") }),
);

export const LoginSearch = Schema.toStandardSchemaV1(
  Schema.Struct({
    redirect: Schema.optionalKey(Schema.String),
    error: Schema.optionalKey(Schema.String),
  }),
);
