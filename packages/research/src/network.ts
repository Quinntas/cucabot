/**
 * Where review research may connect. MCP server URLs come from installation admins, so on
 * a shared server they must not reach the server's own network (loopback, private ranges,
 * cloud metadata). Self-hosters can allow private networks with
 * `RESEARCH_ALLOW_PRIVATE_NETWORKS=true`.
 */
import { isIP } from "node:net";

const ipv4Parts = (address: string): ReadonlyArray<number> | undefined => {
  const parts = address.split(".").map(Number);
  return parts.length === 4 &&
    parts.every((part) => Number.isInteger(part) && part >= 0 && part <= 255)
    ? parts
    : undefined;
};

const privateIpv4 = (address: string): boolean => {
  const parts = ipv4Parts(address);
  if (parts === undefined) {
    return true;
  }
  const [a = 0, b = 0, c = 0] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
};

/** Pure: true for addresses a shared server must not connect to on a tenant's behalf. */
export const isPrivateAddress = (address: string): boolean => {
  const lower = address.toLowerCase().replace(/^\[|\]$/g, "");
  switch (isIP(lower)) {
    case 4:
      return privateIpv4(lower);
    case 6: {
      const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
      if (mapped?.[1] !== undefined) {
        return privateIpv4(mapped[1]);
      }
      return (
        lower === "::" ||
        lower === "::1" ||
        lower.startsWith("::ffff:") ||
        /^f[cd]/.test(lower) ||
        /^fe[89ab]/.test(lower) ||
        lower.startsWith("ff")
      );
    }
    default:
      return true;
  }
};

/** Pure: why a URL can't be used as a research destination, before any DNS lookup. */
export const destinationProblem = (url: string): string | undefined => {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "invalid URL";
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return "only http and https URLs are allowed";
  }
  const host = parsed.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost")) {
    return "private network address";
  }
  return isIP(host.replace(/^\[|\]$/g, "")) !== 0 && isPrivateAddress(host)
    ? "private network address"
    : undefined;
};
