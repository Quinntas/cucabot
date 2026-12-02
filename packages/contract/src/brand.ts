import { Schema } from "effect";
import rawBrand from "../../../brand.config.json";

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
  tagline: Schema.NonEmptyString,
});
export type BrandConfig = typeof BrandConfig.Type;

/** Single source of truth for product, CLI, env, token, and skill names (from `brand.config.json`). */
export const BRAND: BrandConfig = Schema.decodeUnknownSync(BrandConfig)(rawBrand);

export const CLI_ENV_API_KEY = `${BRAND.envPrefix}_API_KEY`;
export const CLI_ENV_API_URL = `${BRAND.envPrefix}_API_URL`;

/** Command users run to install the CLI globally with Bun (switches cleanly from GitHub to npm). */
export const cliInstallCommand = (brand: BrandConfig = BRAND): string =>
  brand.installSource === "npm"
    ? `bun install -g ${brand.cliPackageName}`
    : `bun install -g github:${brand.githubRepo}`;
