import { Schema } from "effect";
import rawBrand from "../../../brand.config.json" with { type: "json" };

export const BrandConfig = Schema.Struct({
  name: Schema.NonEmptyString,
  displayName: Schema.NonEmptyString,
  cliCommand: Schema.NonEmptyString,
  cliPackageName: Schema.NonEmptyString,
  githubRepo: Schema.NonEmptyString,
  installSource: Schema.Literals(["github", "npm"]),
  envPrefix: Schema.NonEmptyString,
  tokenPrefix: Schema.NonEmptyString,
  configDirName: Schema.NonEmptyString,
  repoConfigFile: Schema.NonEmptyString,
  commentMarker: Schema.NonEmptyString,
  botAlias: Schema.NonEmptyString,
  url: Schema.NonEmptyString,
  /** Google tag for the hosted site's analytics; only loads on `url`, after consent. */
  googleTagId: Schema.optionalKey(Schema.String),
  /** Where "Contact sales" and "Support" links send people. */
  contactEmail: Schema.NonEmptyString,
  tagline: Schema.NonEmptyString,
});
export type BrandConfig = typeof BrandConfig.Type;

/** Single source of truth for product, CLI, env, token, and skill names (from `brand.config.json`). */
export const BRAND: BrandConfig = Schema.decodeUnknownSync(BrandConfig)(rawBrand);

/** `mailto:` link to the contact address, with an optional subject line. */
export const contactMailto = (subject?: string, brand: BrandConfig = BRAND): string =>
  subject === undefined
    ? `mailto:${brand.contactEmail}`
    : `mailto:${brand.contactEmail}?subject=${encodeURIComponent(subject)}`;

export const CLI_VERSION = "0.1.0";

export const CLI_ENV_API_KEY = `${BRAND.envPrefix}_API_KEY`;
export const CLI_ENV_API_URL = `${BRAND.envPrefix}_API_URL`;

/** Command users run to install the CLI globally with Bun (switches cleanly from GitHub to npm). */
export const cliInstallCommand = (brand: BrandConfig = BRAND): string =>
  brand.installSource === "npm"
    ? `bun install -g ${brand.cliPackageName}`
    : `bun install -g github:${brand.githubRepo}`;

/** Prebuilt standalone binary installer commands (no Bun runtime required). */
export const cliBinaryInstallCommands = (
  brand: BrandConfig = BRAND,
): { readonly unix: string; readonly windows: string; readonly bun: string } => {
  const rawBase = `https://raw.githubusercontent.com/${brand.githubRepo}/main/scripts`;
  return {
    unix: `curl -fsSL ${rawBase}/install.sh | sh`,
    windows: `irm ${rawBase}/install.ps1 | iex`,
    bun: cliInstallCommand(brand),
  };
};
