/**
 * Production server for the dashboard: serves built client assets from
 * `dist/client` and delegates everything else (SSR, `/api/*` and `/webhooks/*` proxy)
 * to the TanStack Start fetch handler. Run `bun run build` first.
 */
import { matchAgentDocsResponse } from "@cucabot/contract";
import { Predicate } from "effect";
import { join, resolve, sep } from "node:path";

const clientDir = resolve(import.meta.dir, "dist", "client");
const serverEntry = join(import.meta.dir, "dist", "server", "server.js");
const port = Number(process.env["PORT"] ?? 3001);
const configuredPublicUrl = process.env["PUBLIC_URL"]?.trim() || undefined;

type FetchHandler = (request: Request) => Response | Promise<Response>;

const SECURITY_HEADERS: ReadonlyArray<readonly [string, string]> = [
  ["x-content-type-options", "nosniff"],
  ["referrer-policy", "strict-origin-when-cross-origin"],
  ["x-frame-options", "DENY"],
];

const withSecurityHeaders = (response: Response): Response => {
  const headers = new Headers(response.headers);
  for (const [key, value] of SECURITY_HEADERS) {
    if (!headers.has(key)) {
      headers.set(key, value);
    }
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
};

const loadHandler = async (): Promise<FetchHandler> => {
  const module: unknown = await import(serverEntry);
  const entry = Predicate.hasProperty(module, "default") ? module.default : undefined;
  if (!Predicate.hasProperty(entry, "fetch") || !Predicate.isFunction(entry.fetch)) {
    throw new Error(`No fetch handler exported from ${serverEntry}`);
  }
  const handler = entry.fetch;
  return async (request) => {
    const response: unknown = await Reflect.apply(handler, entry, [request]);
    return response instanceof Response
      ? response
      : new Response("Invalid response from server entry", { status: 500 });
  };
};

/** Resolves a URL path to a file inside `dist/client`, rejecting traversal. */
const staticFile = (pathname: string): string | undefined => {
  const candidate = resolve(clientDir, `.${decodeURIComponent(pathname)}`);
  return candidate.startsWith(`${clientDir}${sep}`) ? candidate : undefined;
};

const isAbortError = (error: unknown, signal?: AbortSignal): boolean =>
  signal?.aborted === true ||
  (error instanceof Error && error.name === "AbortError") ||
  (typeof DOMException !== "undefined" &&
    error instanceof DOMException &&
    error.name === "AbortError");

const handler = await loadHandler();

Bun.serve({
  port,
  idleTimeout: 255,
  error(error) {
    if (isAbortError(error)) {
      return new Response(null, { status: 499 });
    }
    process.stderr.write(`Unhandled dashboard server error: ${String(error)}\n`);
    return new Response("Internal server error", { status: 500 });
  },
  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === "/healthz") {
      return Response.json({ status: "ok" });
    }
    const agentDocs = matchAgentDocsResponse(
      request,
      configuredPublicUrl === undefined ? undefined : { serverUrl: configuredPublicUrl },
    );
    if (agentDocs !== undefined) {
      return agentDocs;
    }
    const path = staticFile(pathname);
    if (path !== undefined && pathname !== "/") {
      const file = Bun.file(path);
      if (await file.exists()) {
        const immutable = pathname.startsWith("/assets/");
        return new Response(file, {
          headers: immutable
            ? {
                "cache-control": "public, max-age=31536000, immutable",
                "x-content-type-options": "nosniff",
              }
            : { "x-content-type-options": "nosniff" },
        });
      }
    }
    try {
      return withSecurityHeaders(await handler(request));
    } catch (error) {
      if (isAbortError(error, request.signal)) {
        return new Response(null, { status: 499 });
      }
      throw error;
    }
  },
});

process.stdout.write(`cucabot dashboard listening on http://0.0.0.0:${port}\n`);
