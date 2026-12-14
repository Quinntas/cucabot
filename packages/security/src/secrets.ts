import { matchesAnyGlob } from "@cucabot/core";
import { addedLines, type ChangedFile } from "@cucabot/github";

export interface SecretRule {
  readonly id: string;
  readonly title: string;
  readonly pattern: RegExp;
}

export interface SecretFinding {
  readonly path: string;
  readonly line: number;
  readonly ruleId: string;
  readonly title: string;
  readonly preview: string;
}

export const SECRET_RULES: ReadonlyArray<SecretRule> = [
  { id: "aws-access-key", title: "AWS access key ID", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  {
    id: "github-token",
    title: "GitHub token",
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})\b/,
  },
  { id: "slack-token", title: "Slack token", pattern: /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/ },
  {
    id: "slack-webhook",
    title: "Slack webhook URL",
    pattern: /https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/]{20,}/,
  },
  { id: "stripe-key", title: "Stripe secret key", pattern: /\b[rs]k_live_[A-Za-z0-9]{20,}\b/ },
  { id: "google-api-key", title: "Google API key", pattern: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { id: "openai-key", title: "OpenAI API key", pattern: /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}\b/ },
  { id: "anthropic-key", title: "Anthropic API key", pattern: /\bsk-ant-[A-Za-z0-9_-]{32,}\b/ },
  {
    id: "private-key",
    title: "Private key block",
    pattern: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/,
  },
  {
    id: "jwt",
    title: "JSON Web Token",
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
  },
  {
    id: "connection-string",
    title: "Credentials in connection string",
    pattern: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^\s:@/]+:[^\s@/]{6,}@/,
  },
];

const ASSIGNMENT =
  /(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)["']?\s*[:=]\s*["']([^"'\s]{12,})["']/i;

const IGNORED_FILES = ["*.lock", "package-lock.json", "*.snap", "*.svg", "*.min.js"];

const PLACEHOLDER =
  /(?:example|placeholder|changeme|dummy|test|fake|xxx|\$\{|<[^>]+>|process\.env|os\.environ)/i;

/** Shannon entropy in bits per character. */
export const entropy = (value: string): number => {
  const counts = Map.groupBy(value.split(""), (char) => char);
  return [...counts.values()].reduce((sum, { length: count }) => {
    const probability = count / value.length;
    return sum - probability * Math.log2(probability);
  }, 0);
};

export const maskSecret = (value: string): string =>
  value.length <= 8 ? "****" : `${value.slice(0, 4)}…${value.slice(-2)}`;

const scanLine = (
  text: string,
): ReadonlyArray<{ readonly rule: SecretRule; readonly match: string }> => {
  const hits = SECRET_RULES.flatMap((rule) => {
    const match = rule.pattern.exec(text);
    return match === null ? [] : [{ rule, match: match[0] }];
  });
  if (hits.length > 0) {
    return hits;
  }
  const assignment = ASSIGNMENT.exec(text);
  const value = assignment?.[1];
  return value !== undefined && !PLACEHOLDER.test(value) && entropy(value) >= 3.5
    ? [
        {
          rule: { id: "generic-secret", title: "Hard-coded secret", pattern: ASSIGNMENT },
          match: value,
        },
      ]
    : [];
};

/** Pure: scans added lines of a diff for hard-coded credentials. */
export const scanSecrets = (files: ReadonlyArray<ChangedFile>): ReadonlyArray<SecretFinding> =>
  files
    .filter((file) => !matchesAnyGlob(IGNORED_FILES, file.path))
    .flatMap((file) =>
      addedLines(file).flatMap(({ line, content }) =>
        scanLine(content).map(({ rule, match }) => ({
          path: file.path,
          line,
          ruleId: rule.id,
          title: rule.title,
          preview: maskSecret(match),
        })),
      ),
    );

/** Pure: scans a whole file (for scheduled repository scans) for hard-coded credentials. */
export const scanSecretsInFile = (path: string, content: string): ReadonlyArray<SecretFinding> =>
  matchesAnyGlob(IGNORED_FILES, path)
    ? []
    : content.split(/\r?\n/).flatMap((text, index) =>
        text.length > 2_000
          ? []
          : scanLine(text).map(({ rule, match }) => ({
              path,
              line: index + 1,
              ruleId: rule.id,
              title: rule.title,
              preview: maskSecret(match),
            })),
      );
