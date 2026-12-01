const apiUrl = (): string => process.env["CUCABOT_API_URL"] ?? "http://localhost:3000";

/** Response headers that must not be copied (the body is already decoded). */
const HOP_BY_HOP = ["content-encoding", "content-length", "transfer-encoding", "connection"];

/**
 * Same-origin proxy to the cucabot API server (`/api/*` and `/webhooks/*`).
 * Keeps auth cookies first-party, preserves reverse-proxy headers (such as
 * Cloudflare Tunnel's `x-forwarded-proto`), and forwards raw request bodies
 * untouched so GitHub webhook HMAC verification succeeds.
 */
export const proxyToApi = async ({ request }: { readonly request: Request }): Promise<Response> => {
  const incoming = new URL(request.url);
  const target = new URL(`${incoming.pathname}${incoming.search}`, apiUrl());
  const headers = new Headers(request.headers);
  headers.delete("host");
  if (!headers.has("x-forwarded-host")) {
    headers.set("x-forwarded-host", incoming.host);
  }
  if (!headers.has("x-forwarded-proto")) {
    headers.set("x-forwarded-proto", incoming.protocol.replace(":", ""));
  }
  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  const upstream = await fetch(target, {
    method: request.method,
    headers,
    redirect: "manual",
    ...(hasBody ? { body: await request.arrayBuffer() } : {}),
  });
  const responseHeaders = new Headers(upstream.headers);
  for (const header of HOP_BY_HOP) {
    responseHeaders.delete(header);
  }
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  });
};
