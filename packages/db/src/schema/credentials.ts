import { bigint, boolean, index, jsonb, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { account, user } from "./auth.ts";
import { createdAt, updatedAt } from "./columns.ts";
import { installations, repositories } from "./tenancy.ts";

export type CredentialKind = "api_key" | "account";

interface CredentialVariant {
  readonly effort?: string;
  readonly fastMode?: boolean;
  readonly thinking?: boolean;
}

/** Stored shape of `ModelVariants` from `@cucabot/contract` (validated there). */
export interface CredentialVariants {
  readonly review?: CredentialVariant;
  readonly fast?: CredentialVariant;
}

export const modelCredentials = pgTable(
  "model_credentials",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    installationId: bigint("installation_id", { mode: "number" })
      .notNull()
      .references(() => installations.id, { onDelete: "cascade" }),
    /** `null` applies across all repositories; non-null overrides for a single repository. */
    repoId: bigint("repo_id", { mode: "number" }).references(() => repositories.id, {
      onDelete: "cascade",
    }),
    provider: text("provider").notNull(),
    kind: text("kind").$type<CredentialKind>().notNull(),
    label: text("label").notNull(),
    ciphertext: text("ciphertext"),
    baseUrl: text("base_url"),
    userId: text("user_id").references(() => user.id, { onDelete: "set null" }),
    accountId: text("account_id").references(() => account.id, { onDelete: "cascade" }),
    options: jsonb("options").$type<Readonly<Record<string, string>>>().notNull().default({}),
    reviewModel: text("review_model").notNull(),
    fastModel: text("fast_model"),
    /** Per-tier model options (reasoning effort, fast mode, thinking); see `ModelVariants`. */
    variants: jsonb("variants").$type<CredentialVariants>().notNull().default({}),
    isDefault: boolean("is_default").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("model_credentials_installation_idx").on(table.installationId),
    index("model_credentials_scope_idx").on(table.installationId, table.repoId),
  ],
);
