import { describe, expect, it } from "bun:test";
import { buildForwardHeaders, stripHopByHopHeaders } from "../src/lib/proxy.ts";

describe("proxy header helpers", () => {
  it("strips host and populates fallback forwarding headers", () => {
    const incoming = new URL("http://localhost:3091/api/me");
    const original = new Headers({
      host: "localhost:3091",
      cookie: "session=abc",
    });

    const forwarded = buildForwardHeaders(incoming, original);
    expect(forwarded.get("host")).toBeNull();
    expect(forwarded.get("cookie")).toBe("session=abc");
    expect(forwarded.get("x-forwarded-host")).toBe("localhost:3091");
    expect(forwarded.get("x-forwarded-proto")).toBe("http");
  });

  it("preserves existing reverse-proxy headers and webhook signatures", () => {
    const incoming = new URL("http://web:3001/webhooks/github");
    const original = new Headers({
      host: "web:3001",
      "x-forwarded-host": "cucabot.example.com",
      "x-forwarded-proto": "https",
      "x-hub-signature-256": "sha256=deadbeef",
    });

    const forwarded = buildForwardHeaders(incoming, original);
    expect(forwarded.get("x-forwarded-host")).toBe("cucabot.example.com");
    expect(forwarded.get("x-forwarded-proto")).toBe("https");
    expect(forwarded.get("x-hub-signature-256")).toBe("sha256=deadbeef");
  });

  it("removes hop-by-hop response headers while keeping content-type and set-cookie", () => {
    const original = new Headers({
      "content-type": "application/json",
      "content-encoding": "gzip",
      "content-length": "42",
      "transfer-encoding": "chunked",
      connection: "keep-alive",
      "set-cookie": "session=abc; Path=/; HttpOnly",
    });

    const stripped = stripHopByHopHeaders(original);
    expect(stripped.get("content-type")).toBe("application/json");
    expect(stripped.get("set-cookie")).toBe("session=abc; Path=/; HttpOnly");
    expect(stripped.get("content-encoding")).toBeNull();
    expect(stripped.get("content-length")).toBeNull();
    expect(stripped.get("transfer-encoding")).toBeNull();
    expect(stripped.get("connection")).toBeNull();
  });
});
