/**
 * Pure helpers for `scripts/create-github-app.ts`: the GitHub App Manifest that
 * registers a cucabot App in one click, and the `.env` values from its conversion.
 * https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest
 */

/** Repository, organization, and account permissions cucabot needs (see the README). */
export const APP_PERMISSIONS = {
  contents: "write",
  pull_requests: "write",
  issues: "write",
  checks: "write",
  actions: "read",
  statuses: "read",
  metadata: "read",
  members: "read",
  email_addresses: "read",
} as const;

export const APP_EVENTS = [
  "pull_request",
  "pull_request_review",
  "pull_request_review_comment",
  "pull_request_review_thread",
  "issue_comment",
  "workflow_run",
  "push",
] as const;

export interface ManifestOptions {
  /** Origin people open in the browser (`PUBLIC_URL`). */
  readonly publicUrl: string;
  /** Where GitHub sends the browser back with the one-time code. */
  readonly redirectUrl: string;
  readonly name: string;
  readonly public?: boolean;
}

const trimSlash = (url: string) => url.replace(/\/+$/, "");

export const buildManifest = (options: ManifestOptions) => {
  const base = trimSlash(options.publicUrl);
  return {
    name: options.name,
    url: base,
    description: "Self-hosted AI code review for pull requests.",
    hook_attributes: { url: `${base}/webhooks/github`, active: true },
    redirect_url: options.redirectUrl,
    callback_urls: [`${base}/api/auth/callback/github`],
    public: options.public ?? false,
    default_permissions: APP_PERMISSIONS,
    default_events: APP_EVENTS,
  };
};

/** The page that registers the App: personal account, or an organization when given. */
export const registrationUrl = (input: {
  readonly githubUrl: string;
  readonly org?: string | undefined;
  readonly state: string;
}): string => {
  const base = trimSlash(input.githubUrl);
  const path =
    input.org === undefined || input.org === ""
      ? "/settings/apps/new"
      : `/organizations/${encodeURIComponent(input.org)}/settings/apps/new`;
  return `${base}${path}?state=${encodeURIComponent(input.state)}`;
};

/** REST API base for github.com or a GitHub Enterprise Server host. */
export const apiUrlFor = (githubUrl: string): string => {
  const base = trimSlash(githubUrl);
  return base === "https://github.com" ? "https://api.github.com" : `${base}/api/v3`;
};

/** The fields cucabot needs from `POST /app-manifests/{code}/conversions`. */
export interface ManifestConversion {
  readonly id: number;
  readonly slug: string;
  readonly client_id: string;
  readonly client_secret: string;
  readonly webhook_secret: string;
  readonly pem: string;
}

export const isManifestConversion = (value: unknown): value is ManifestConversion => {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = new Map<string, unknown>(Object.entries(value));
  return (
    typeof record.get("id") === "number" &&
    ["slug", "client_id", "client_secret", "webhook_secret", "pem"].every(
      (key) => typeof record.get(key) === "string",
    )
  );
};

/** Pure: `.env` entries for a new App. The PEM is quoted with `\n` escapes, as `.env.example` expects. */
export const envEntries = (
  conversion: ManifestConversion,
  githubUrl: string,
): ReadonlyArray<readonly [string, string]> => [
  ["GITHUB_APP_ID", String(conversion.id)],
  ["GITHUB_APP_SLUG", conversion.slug],
  [
    "GITHUB_APP_PRIVATE_KEY",
    `"${conversion.pem.trim().replaceAll("\r\n", "\n").replaceAll("\n", "\\n")}"`,
  ],
  ["GITHUB_WEBHOOK_SECRET", conversion.webhook_secret],
  ["GITHUB_CLIENT_ID", conversion.client_id],
  ["GITHUB_CLIENT_SECRET", conversion.client_secret],
  ...(apiUrlFor(githubUrl) === "https://api.github.com"
    ? []
    : [["GITHUB_API_URL", apiUrlFor(githubUrl)] as const]),
];

/**
 * Pure: sets each key in an existing `.env` text, replacing an active
 * `KEY=` line in place (comments are left alone) and appending the rest.
 */
export const mergeEnv = (
  text: string,
  entries: ReadonlyArray<readonly [string, string]>,
): string => {
  const lines = text === "" ? [] : text.replaceAll("\r\n", "\n").replace(/\n$/, "").split("\n");
  const pending = new Map(entries);
  const merged = lines.map((line) => {
    const match = /^([A-Z0-9_]+)=/.exec(line);
    const key = match?.[1];
    if (key === undefined || !pending.has(key)) {
      return line;
    }
    const value = pending.get(key);
    pending.delete(key);
    return `${key}=${value}`;
  });
  const appended = [...pending].map(([key, value]) => `${key}=${value}`);
  const header =
    appended.length > 0 && merged.length > 0 ? ["", "# Added by create-github-app"] : [];
  return [...merged, ...header, ...appended].join("\n") + "\n";
};

/** Pure: escapes text for an HTML attribute or element body. */
export const escapeHtml = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

/** Pure: a page that posts the manifest to GitHub as soon as it loads. */
export const autoSubmitPage = (action: string, manifest: object): string => `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Create the cucabot GitHub App</title></head>
<body>
<form id="register" method="post" action="${escapeHtml(action)}">
<input type="hidden" name="manifest" value="${escapeHtml(JSON.stringify(manifest))}">
<p>Opening GitHub to create the App…</p>
<noscript><button type="submit">Continue to GitHub</button></noscript>
</form>
<script>document.getElementById("register").submit();</script>
</body>
</html>`;
