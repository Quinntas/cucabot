import { createApi } from "@cucabot/client";
import { BRAND } from "@cucabot/contract";
import { randomBytes } from "node:crypto";
import { hostname } from "node:os";
import { createInterface } from "node:readline/promises";
import { normalizeServerUrl, writeStoredCredentials } from "./credentials.ts";

const openBrowser = (url: string): void => {
  const command =
    process.platform === "win32"
      ? ["cmd", "/c", "start", "", url]
      : process.platform === "darwin"
        ? ["open", url]
        : ["xdg-open", url];
  try {
    Bun.spawn(command, { stdout: "ignore", stderr: "ignore" });
  } catch {
    // Fallback: user can open the printed URL manually.
  }
};

const SUCCESS_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><title>${BRAND.displayName} CLI authorized</title>
<style>body{font-family:system-ui,sans-serif;background:#0b0d0b;color:#f5f5f5;display:grid;place-items:center;min-height:100vh;margin:0}
.card{max-width:420px;padding:28px;border:1px solid #262926;border-radius:14px;background:#131613;text-align:center}
h1{font-size:18px;margin:0 0 8px}p{font-size:14px;color:#a3a3a3;margin:0}</style></head>
<body><div class="card"><h1>${BRAND.displayName} CLI authorized</h1>
<p>You can close this tab and return to your terminal.</p></div></body></html>`;

const promptToken = async (authUrl: string): Promise<string> => {
  process.stdout.write(`Open this URL in your browser to authorize the CLI:\n  ${authUrl}\n\n`);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const pasted = await rl.question("Paste the token here: ");
    return pasted.trim();
  } finally {
    rl.close();
  }
};

export interface LoginOptions {
  readonly serverUrl: string;
  readonly noBrowser?: boolean;
}

/** Browser-once OAuth login: starts a temporary loopback receiver and saves the issued token. */
export const runBrowserLogin = async (options: LoginOptions): Promise<void> => {
  const serverUrl = normalizeServerUrl(options.serverUrl);
  const host = hostname();

  let token: string;
  if (options.noBrowser === true) {
    const authUrl = new URL("/cli/auth", serverUrl);
    authUrl.searchParams.set("host", host);
    token = await promptToken(authUrl.toString());
  } else {
    const state = randomBytes(16).toString("hex");
    let resolveToken: ((value: string) => void) | undefined;
    let rejectToken: ((reason: Error) => void) | undefined;
    const tokenPromise = new Promise<string>((resolve, reject) => {
      resolveToken = resolve;
      rejectToken = reject;
    });

    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const url = new URL(request.url);
        if (url.pathname !== "/callback") {
          return new Response("Not found", { status: 404 });
        }
        const returnedState = url.searchParams.get("state");
        const returnedToken = url.searchParams.get("token");
        if (returnedState !== state || returnedToken === null || returnedToken === "") {
          rejectToken?.(new Error("Invalid OAuth callback state or missing token"));
          return new Response("Authorization failed. Check your terminal.", { status: 400 });
        }
        resolveToken?.(returnedToken);
        return new Response(SUCCESS_HTML, {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      },
    });

    const authUrl = new URL("/cli/auth", serverUrl);
    authUrl.searchParams.set("port", String(server.port));
    authUrl.searchParams.set("state", state);
    authUrl.searchParams.set("host", host);

    process.stdout.write(`Opening browser to authorize ${BRAND.displayName} CLI…\n`);
    process.stdout.write(`If the browser did not open, visit:\n  ${authUrl.toString()}\n`);
    openBrowser(authUrl.toString());

    const timeout = setTimeout(
      () => {
        rejectToken?.(new Error("Timed out waiting for browser authorization (5 minutes)"));
      },
      5 * 60 * 1000,
    );

    try {
      token = await tokenPromise;
    } finally {
      clearTimeout(timeout);
      void server.stop(true);
    }
  }

  if (token === "") {
    throw new Error("No token provided");
  }

  const api = createApi(serverUrl, undefined, token);
  const me = await api.me();
  writeStoredCredentials({
    serverUrl,
    token,
    userEmail: me.email,
    userName: me.name,
  });
  process.stdout.write(`Signed in as ${me.name} (${me.email}) on ${serverUrl}\n`);
};
