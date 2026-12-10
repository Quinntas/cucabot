#!/usr/bin/env bun
/**
 * One-click GitHub App setup with the App Manifest flow:
 * opens GitHub with cucabot's permissions and events filled in, then exchanges the
 * returned code for the App's credentials and writes them to `.env`.
 *
 *   bun scripts/create-github-app.ts --public-url https://cucabot.example.com [--org acme]
 */
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  apiUrlFor,
  autoSubmitPage,
  buildManifest,
  envEntries,
  escapeHtml,
  isManifestConversion,
  mergeEnv,
  registrationUrl,
} from "./github-app-manifest.ts";

const USAGE = `Usage:
  bun scripts/create-github-app.ts [options]

Options:
  --public-url <url>   Origin people open in the browser (default: $PUBLIC_URL or http://localhost:3091)
  --org <login>        Register the App on this organization (default: your personal account)
  --name <name>        App name; GitHub lets you edit it before creating (default: cucabot)
  --github-url <url>   GitHub Enterprise Server origin (default: https://github.com)
  --port <port>        Local port for the one-time redirect (default: 3999)
  --env-file <path>    File to update with the new credentials (default: .env)
  --print              Print the credentials instead of writing a file
`;

const flag = (name: string): string | undefined => {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
};

if (process.argv.includes("--help") || process.argv.includes("-h")) {
  process.stdout.write(`${USAGE}\n`);
  process.exit(0);
}

const publicUrl = flag("public-url") ?? process.env["PUBLIC_URL"] ?? "http://localhost:3091";
const githubUrl = flag("github-url") ?? "https://github.com";
const port = Number(flag("port") ?? 3999);
const envFile = resolve(flag("env-file") ?? ".env");
const printOnly = process.argv.includes("--print");
const state = randomBytes(16).toString("hex");
const redirectUrl = `http://localhost:${port}/callback`;
const manifest = buildManifest({ publicUrl, redirectUrl, name: flag("name") ?? "cucabot" });
const action = registrationUrl({ githubUrl, org: flag("org"), state });

if (/localhost|127\.0\.0\.1/.test(publicUrl)) {
  process.stderr.write(
    `Note: ${publicUrl} is not reachable from GitHub, so webhooks won't arrive. Forward them with smee.io or a tunnel, then update the webhook URL in the App settings.\n`,
  );
}

const page = (title: string, body: string, status = 200) =>
  new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head><body style="font-family:system-ui;max-width:40rem;margin:4rem auto;padding:0 1rem"><h1>${escapeHtml(title)}</h1>${body}</body></html>`,
    { status, headers: { "content-type": "text/html; charset=utf-8" } },
  );

const exchange = async (code: string) => {
  const response = await fetch(
    `${apiUrlFor(githubUrl)}/app-manifests/${encodeURIComponent(code)}/conversions`,
    {
      method: "POST",
      headers: {
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "cucabot-setup",
      },
    },
  );
  if (!response.ok) {
    throw new Error(`GitHub answered ${response.status}: ${await response.text()}`);
  }
  const body: unknown = await response.json();
  if (!isManifestConversion(body)) {
    throw new Error("GitHub's response is missing the App credentials");
  }
  return body;
};

let finish: () => void = () => {};
const done = new Promise<void>((resolveDone) => {
  finish = resolveDone;
});

const server = Bun.serve({
  hostname: "localhost",
  port,
  fetch: async (request) => {
    const url = new URL(request.url);
    if (url.pathname === "/") {
      return new Response(autoSubmitPage(action, manifest), {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
    if (url.pathname !== "/callback") {
      return new Response("Not found", { status: 404 });
    }
    const code = url.searchParams.get("code");
    if (code === null || url.searchParams.get("state") !== state) {
      return page("That link is not valid", "<p>Start again from the terminal.</p>", 400);
    }
    try {
      const conversion = await exchange(code);
      const entries = envEntries(conversion, githubUrl);
      if (printOnly) {
        process.stdout.write(
          `\n${entries.map(([key, value]) => `${key}=${value}`).join("\n")}\n\n`,
        );
      } else {
        const existing = existsSync(envFile) ? readFileSync(envFile, "utf8") : "";
        writeFileSync(envFile, mergeEnv(existing, entries), { mode: 0o600 });
        // `mode` only applies to new files; the file now holds the App's private key.
        chmodSync(envFile, 0o600);
        process.stdout.write(`Wrote the GitHub App credentials to ${envFile}\n`);
      }
      const install = `${githubUrl.replace(/\/+$/, "")}/apps/${encodeURIComponent(conversion.slug)}/installations/new`;
      process.stdout.write(`Install the App on your repositories: ${install}\n`);
      return page(
        "GitHub App created",
        `<p>Credentials for <strong>${escapeHtml(conversion.slug)}</strong> are ${printOnly ? "printed in the terminal" : "saved to your .env file"}. Restart cucabot, then <a href="${escapeHtml(install)}">install the App</a> on your repositories.</p>`,
      );
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      return page("Could not finish the setup", `<p>${escapeHtml(String(error))}</p>`, 502);
    } finally {
      setTimeout(finish, 500);
    }
  },
});

process.stdout.write(
  `Open http://localhost:${server.port}/ to create the GitHub App (the link works once).\n`,
);
await done;
await server.stop();
