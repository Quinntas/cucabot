import { Auth, Vault } from "@cucabot/auth";
import { Automations } from "@cucabot/automations";
import { Billing, Entitlements, PolarClient } from "@cucabot/billing";
import { CodeGraph, Parser } from "@cucabot/code-graph";
import { AppConfig } from "@cucabot/config";
import { Credentials } from "@cucabot/credentials";
import { Db } from "@cucabot/db";
import { Checkout, GitHubApp } from "@cucabot/github";
import { Guidelines } from "@cucabot/guidelines";
import { CompanyMetrics, Insights, Operations } from "@cucabot/insights";
import { Integrations } from "@cucabot/integrations";
import { JobQueue } from "@cucabot/jobs";
import { Models } from "@cucabot/llm";
import { Memories } from "@cucabot/memory";
import { Research } from "@cucabot/research";
import { Reviewer, ReviewStore } from "@cucabot/review";
import { SupplyChain } from "@cucabot/security";
import { AuditLog, Tenancy } from "@cucabot/tenancy";
import { BunServices } from "@effect/platform-bun";
import { Layer } from "effect";

/** Configuration and platform services (file system, child processes, paths). */
const Base = Layer.mergeAll(AppConfig.layer, BunServices.layer);

/** External resources: Postgres, the GitHub App, Polar.sh client, and the secret vault. */
const Infrastructure = Layer.mergeAll(
  Db.layer,
  GitHubApp.layer,
  Vault.layer,
  PolarClient.layer,
).pipe(Layer.provideMerge(Base));

/** Stateful services backed directly by infrastructure. */
const Core = Layer.mergeAll(
  Auth.layer,
  Tenancy.layer,
  AuditLog.layer,
  Entitlements.layer,
  JobQueue.layer,
  ReviewStore.layer,
  Guidelines.layer,
  Memories.layer,
  Insights.layer,
  Operations.layer,
  CompanyMetrics.layer,
  Parser.layer,
  Checkout.layer,
  SupplyChain.layer,
).pipe(Layer.provideMerge(Infrastructure));

const Domain = Layer.mergeAll(
  Research.layer,
  Billing.layer,
  Credentials.layer,
  CodeGraph.layer,
  Integrations.layer,
).pipe(Layer.provideMerge(Core));

/** Every service the application needs, wired once. */
export const AppLayer = Layer.mergeAll(Models.layer, Reviewer.layer, Automations.layer).pipe(
  Layer.provideMerge(Domain),
);
