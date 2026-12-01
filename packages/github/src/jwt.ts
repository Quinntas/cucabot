import { createPrivateKey, createSign } from "node:crypto";

const base64Url = (input: string | Buffer): string => Buffer.from(input).toString("base64url");

/** Normalises keys pasted into env files with literal `\n` sequences. */
export const normalizePem = (pem: string): string => pem.replaceAll(String.raw`\n`, "\n").trim();

/**
 * Signs a GitHub App JWT (RS256). `iat` is backdated by 60s to absorb clock
 * drift and the token is valid for nine minutes, as GitHub recommends.
 */
export const signAppJwt = (appId: string, privateKeyPem: string, nowSeconds: number): string => {
  const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64Url(
    JSON.stringify({ iat: nowSeconds - 60, exp: nowSeconds + 9 * 60, iss: appId }),
  );
  const key = createPrivateKey(normalizePem(privateKeyPem));
  const signature = createSign("RSA-SHA256").update(`${header}.${payload}`).sign(key);
  return `${header}.${payload}.${base64Url(signature)}`;
};
