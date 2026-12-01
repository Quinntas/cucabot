import { BRAND, CLI_ENV_API_KEY, CLI_ENV_API_URL } from "@cucabot/contract";
import { Option, Schema } from "effect";
import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const StoredCredentials = Schema.Struct({
  serverUrl: Schema.NonEmptyString,
  token: Schema.NonEmptyString,
  expiresAt: Schema.optionalKey(Schema.String),
  userEmail: Schema.optionalKey(Schema.String),
  userName: Schema.optionalKey(Schema.String),
});
export type StoredCredentials = typeof StoredCredentials.Type;

export interface ActiveAuth {
  readonly serverUrl: string;
  readonly token: string;
  readonly source: "env" | "file";
  readonly expiresAt: string | undefined;
  readonly userEmail: string | undefined;
  readonly userName: string | undefined;
}

const decodeStored = Schema.decodeUnknownOption(StoredCredentials);

export const credentialsPath = (): string => {
  const base = process.env["XDG_CONFIG_HOME"] ?? join(homedir(), ".config");
  return join(base, BRAND.configDirName, "credentials.json");
};

export const normalizeServerUrl = (url: string): string => url.trim().replace(/\/+$/, "");

export const readStoredCredentials = (): Option.Option<StoredCredentials> => {
  const file = credentialsPath();
  if (!existsSync(file)) {
    return Option.none();
  }
  try {
    const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
    return decodeStored(raw);
  } catch {
    return Option.none();
  }
};

export const writeStoredCredentials = (creds: StoredCredentials): void => {
  const file = credentialsPath();
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    file,
    `${JSON.stringify({ ...creds, serverUrl: normalizeServerUrl(creds.serverUrl) }, null, 2)}\n`,
    { encoding: "utf8", mode: 0o600 },
  );
  try {
    chmodSync(file, 0o600);
  } catch {
    // Best-effort on Windows filesystems that do not support POSIX modes.
  }
};

export const clearStoredCredentials = (): boolean => {
  const file = credentialsPath();
  if (!existsSync(file)) {
    return false;
  }
  unlinkSync(file);
  return true;
};

/** Resolves auth from environment variables first, falling back to stored credentials. */
export const resolveAuth = (serverOverride?: string): Option.Option<ActiveAuth> => {
  const envToken = process.env[CLI_ENV_API_KEY]?.trim();
  const envUrl = process.env[CLI_ENV_API_URL]?.trim();
  const stored = Option.getOrUndefined(readStoredCredentials());

  if (envToken !== undefined && envToken !== "") {
    const serverUrl = normalizeServerUrl(
      serverOverride ?? envUrl ?? stored?.serverUrl ?? "http://localhost:3091",
    );
    return Option.some({
      serverUrl,
      token: envToken,
      source: "env",
      expiresAt: undefined,
      userEmail: undefined,
      userName: undefined,
    });
  }
  if (stored === undefined) {
    return Option.none();
  }
  return Option.some({
    serverUrl: normalizeServerUrl(serverOverride ?? envUrl ?? stored.serverUrl),
    token: stored.token,
    source: "file",
    expiresAt: stored.expiresAt,
    userEmail: stored.userEmail,
    userName: stored.userName,
  });
};
