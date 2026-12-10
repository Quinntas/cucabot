import { describe, expect, test } from "bun:test";
import {
  APP_EVENTS,
  apiUrlFor,
  autoSubmitPage,
  buildManifest,
  envEntries,
  isManifestConversion,
  mergeEnv,
  registrationUrl,
} from "./github-app-manifest.ts";

const conversion = {
  id: 42,
  slug: "cucabot-acme",
  client_id: "Iv1.abc",
  client_secret: "shh",
  webhook_secret: "hook",
  pem: "-----BEGIN RSA PRIVATE KEY-----\r\nAAA\r\nBBB\r\n-----END RSA PRIVATE KEY-----\r\n",
};

describe("GitHub App manifest", () => {
  test("points the webhook and sign-in callback at the public URL", () => {
    const manifest = buildManifest({
      publicUrl: "https://cucabot.example.com/",
      redirectUrl: "http://localhost:3999/callback",
      name: "cucabot",
    });
    expect(manifest.hook_attributes.url).toBe("https://cucabot.example.com/webhooks/github");
    expect(manifest.callback_urls).toEqual([
      "https://cucabot.example.com/api/auth/callback/github",
    ]);
    expect(manifest.public).toBe(false);
    expect(manifest.default_permissions.pull_requests).toBe("write");
    expect(manifest.default_events).toEqual(APP_EVENTS);
  });

  test("registers on the personal account or an organization", () => {
    expect(registrationUrl({ githubUrl: "https://github.com", state: "s" })).toBe(
      "https://github.com/settings/apps/new?state=s",
    );
    expect(registrationUrl({ githubUrl: "https://github.com/", org: "acme", state: "s" })).toBe(
      "https://github.com/organizations/acme/settings/apps/new?state=s",
    );
  });

  test("uses /api/v3 on GitHub Enterprise Server", () => {
    expect(apiUrlFor("https://github.com")).toBe("https://api.github.com");
    expect(apiUrlFor("https://ghe.acme.dev")).toBe("https://ghe.acme.dev/api/v3");
  });

  test("escapes the manifest inside the auto-submit form", () => {
    const html = autoSubmitPage("https://github.com/settings/apps/new?state=s", {
      name: `"><script>alert(1)</script>`,
    });
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&quot;&gt;&lt;script&gt;");
  });

  test("validates the conversion response", () => {
    expect(isManifestConversion(conversion)).toBe(true);
    expect(isManifestConversion({ ...conversion, pem: undefined })).toBe(false);
    expect(isManifestConversion(null)).toBe(false);
  });
});

describe(".env values", () => {
  test("quotes the private key with \\n escapes", () => {
    const entries = new Map(envEntries(conversion, "https://github.com"));
    expect(entries.get("GITHUB_APP_ID")).toBe("42");
    expect(entries.get("GITHUB_APP_PRIVATE_KEY")).toBe(
      '"-----BEGIN RSA PRIVATE KEY-----\\nAAA\\nBBB\\n-----END RSA PRIVATE KEY-----"',
    );
    expect(entries.has("GITHUB_API_URL")).toBe(false);
    expect(new Map(envEntries(conversion, "https://ghe.acme.dev")).get("GITHUB_API_URL")).toBe(
      "https://ghe.acme.dev/api/v3",
    );
  });

  test("replaces existing keys in place, keeps comments, and appends the rest", () => {
    const text = "# GitHub\n# GITHUB_APP_ID=old-comment\nGITHUB_APP_ID=\nPORT=3000\n";
    expect(
      mergeEnv(text, [
        ["GITHUB_APP_ID", "42"],
        ["GITHUB_CLIENT_ID", "Iv1.abc"],
      ]),
    ).toBe(
      "# GitHub\n# GITHUB_APP_ID=old-comment\nGITHUB_APP_ID=42\nPORT=3000\n\n# Added by create-github-app\nGITHUB_CLIENT_ID=Iv1.abc\n",
    );
    expect(mergeEnv("", [["GITHUB_APP_ID", "42"]])).toBe("GITHUB_APP_ID=42\n");
  });
});
