import { AppConfig } from "@cucabot/config";
import { Context, Effect, Layer, Redacted, Schema } from "effect";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

export class VaultError extends Schema.TaggedError<VaultError>()("VaultError", {
  message: Schema.String,
}) {}

const VERSION = "v1";
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** Derives a 256-bit key from any secret string so operators can use passphrases. */
export const deriveKey = (secret: string): Buffer => createHash("sha256").update(secret).digest();

export const seal = (key: Buffer, plaintext: string): string => {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return `${VERSION}:${Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64")}`;
};

export const open = (key: Buffer, sealed: string): string => {
  const [version, payload] = sealed.split(":", 2);
  if (version !== VERSION || payload === undefined) {
    throw new Error("Unsupported ciphertext format");
  }
  const bytes = Buffer.from(payload, "base64");
  const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, IV_BYTES));
  decipher.setAuthTag(bytes.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
  return Buffer.concat([
    decipher.update(bytes.subarray(IV_BYTES + TAG_BYTES)),
    decipher.final(),
  ]).toString("utf8");
};

/** Encrypts secrets at rest (BYOK API keys, integration tokens). */
export class Vault extends Context.Service<
  Vault,
  {
    encrypt(plaintext: Redacted.Redacted): Effect.Effect<string, VaultError>;
    decrypt(ciphertext: string): Effect.Effect<Redacted.Redacted, VaultError>;
  }
>()("@cucabot/auth/Vault") {
  static readonly layer = Layer.effect(
    Vault,
    Effect.gen(function* () {
      const config = yield* AppConfig;
      const key = deriveKey(Redacted.value(config.encryptionKey));

      const encrypt = (plaintext: Redacted.Redacted) =>
        Effect.try({
          try: () => seal(key, Redacted.value(plaintext)),
          catch: () => new VaultError({ message: "Encryption failed" }),
        });

      const decrypt = (ciphertext: string) =>
        Effect.try({
          try: () => Redacted.make(open(key, ciphertext)),
          catch: () => new VaultError({ message: "Decryption failed (wrong ENCRYPTION_KEY?)" }),
        });

      return Vault.of({ encrypt, decrypt });
    }),
  );
}
