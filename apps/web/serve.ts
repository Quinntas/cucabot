/**
 * Production server for the dashboard: serves built client assets from
 * `dist/client` and delegates everything else (SSR, `/api/*` proxy) to the
 * TanStack Start fetch handler. Run `bun run build` first.
 */
import { Predicate } from "effect";
import { join, resolve, sep } from "node:path";

const clientDir = resolve(import.meta.dir, "dist", "client");
const serverEntry = join(import.meta.dir, "dist", "server", "server.js");
const port = Number(process.env["PORT"] ?? 3001);

type FetchHandler = (request: Request) => Response | Promise<Response>;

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

const handler = await loadHandler();

Bun.serve({
  port,
  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === "/healthz") {
      return Response.json({ status: "ok" });
    }
    const path = staticFile(pathname);
    if (path !== undefined && pathname !== "/") {
      const file = Bun.file(path);
      if (await file.exists()) {
        const immutable = pathname.startsWith("/assets/");
        return new Response(file, {
          headers: immutable ? { "cache-control": "public, max-age=31536000, immutable" } : {},
        });
      }
    }
    return handler(request);
  },
});

process.stdout.write(`cucabot dashboard listening on http://localhost:${port}\n`);
