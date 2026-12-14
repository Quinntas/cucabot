/**
 * Rule-based infrastructure-as-code checks: Dockerfiles, Kubernetes manifests, Terraform,
 * and GitHub Actions workflows. Deterministic and line-based, so each finding points at
 * the exact line that introduced it.
 */
import { addedLines, type ChangedFile } from "@cucabot/github";

export type IacKind = "dockerfile" | "kubernetes" | "terraform" | "github-actions";
export type IacSeverity = "critical" | "high" | "medium" | "low";

export interface IacFinding {
  readonly path: string;
  readonly line: number;
  readonly ruleId: string;
  readonly kind: IacKind;
  readonly severity: IacSeverity;
  readonly title: string;
  readonly explanation: string;
  readonly impact: string;
}

interface LineRule {
  readonly id: string;
  readonly severity: IacSeverity;
  readonly title: string;
  readonly explanation: string;
  readonly impact: string;
  readonly test: (line: string, context: RuleContext) => boolean;
}

interface RuleContext {
  readonly lines: ReadonlyArray<string>;
  /** Zero-based index of the line being checked. */
  readonly index: number;
  readonly content: string;
}

/** Pure: which IaC family a path belongs to, if any. */
export const iacKind = (path: string, content?: string): IacKind | undefined => {
  const name = path.split("/").at(-1) ?? path;
  if (/^Dockerfile(\..+)?$|\.dockerfile$/i.test(name) || /^Containerfile$/.test(name)) {
    return "dockerfile";
  }
  if (/^\.github\/workflows\/[^/]+\.ya?ml$/.test(path)) {
    return "github-actions";
  }
  if (name.endsWith(".tf")) {
    return "terraform";
  }
  if (
    /\.ya?ml$/.test(name) &&
    (content === undefined ||
      (/^\s*apiVersion:/m.test(content) && /^\s*kind:\s*[A-Z]/m.test(content)))
  ) {
    return content === undefined ? undefined : "kubernetes";
  }
  return undefined;
};

const near = (context: RuleContext, pattern: RegExp, radius: number) =>
  context.lines
    .slice(Math.max(0, context.index - radius), context.index + 1)
    .some((line) => pattern.test(line));

const DOCKERFILE_RULES: ReadonlyArray<LineRule> = [
  {
    id: "docker-curl-pipe-shell",
    severity: "high",
    title: "Remote script piped into a shell",
    explanation: "The build downloads a script and runs it unverified.",
    impact: "A compromised or spoofed download runs arbitrary code in the image.",
    test: (line) => /\b(curl|wget)\b[^|#]*\|\s*(sudo\s+)?(ba|z|da)?sh\b/.test(line),
  },
  {
    id: "docker-secret-env",
    severity: "high",
    title: "Secret baked into the image",
    explanation: "A credential is set with ENV or ARG, so it stays in the image layers.",
    impact: "Anyone who can pull the image can read the secret.",
    test: (line) =>
      /^\s*(ENV|ARG)\s+\w*(PASSWORD|SECRET|TOKEN|API_?KEY|PRIVATE_?KEY)\w*\s*[= ]\s*\S+/i.test(
        line,
      ) && !/\$\{?\w+\}?\s*$/.test(line),
  },
  {
    id: "docker-root-user",
    severity: "medium",
    title: "Container runs as root",
    explanation: "`USER root` makes the container process run with root privileges.",
    impact: "A container escape or app exploit gets root on the container.",
    test: (line) => /^\s*USER\s+(root|0)(\s|$)/i.test(line),
  },
  {
    id: "docker-add-url",
    severity: "medium",
    title: "ADD downloads from a URL",
    explanation: "ADD with a URL fetches remote content without checksum verification.",
    impact: "The image can silently change or be tampered with between builds.",
    test: (line) => /^\s*ADD\s+(--\S+\s+)*https?:\/\//i.test(line),
  },
  {
    id: "docker-unpinned-image",
    severity: "low",
    title: "Base image is not pinned",
    explanation: "The image uses `latest` or no tag, so builds pick up whatever is newest.",
    impact: "Builds stop being reproducible and can pull in breaking or malicious updates.",
    test: (line, context) => {
      const match = /^\s*FROM\s+(?:--\S+\s+)*([^\s]+)/i.exec(line);
      const image = match?.[1];
      if (
        image === undefined ||
        image === "scratch" ||
        image.includes("$") ||
        image.includes("@")
      ) {
        return false;
      }
      const stages = [...context.content.matchAll(/^\s*FROM\s+\S+\s+AS\s+(\S+)/gim)].map((stage) =>
        stage[1]?.toLowerCase(),
      );
      if (stages.includes(image.toLowerCase())) {
        return false;
      }
      const lastSegment = image.split("/").at(-1) ?? image;
      return !lastSegment.includes(":") || lastSegment.endsWith(":latest");
    },
  },
  {
    id: "docker-chmod-777",
    severity: "medium",
    title: "World-writable permissions",
    explanation: "`chmod 777` lets every user in the container modify these files.",
    impact: "Any process in the container can tamper with code or config.",
    test: (line) => /\bchmod\s+(-R\s+)?0?777\b/.test(line),
  },
];

const KUBERNETES_RULES: ReadonlyArray<LineRule> = [
  {
    id: "k8s-privileged",
    severity: "high",
    title: "Privileged container",
    explanation: "`privileged: true` gives the container almost full access to the host.",
    impact: "A compromised container can take over the node.",
    test: (line) => /^\s*privileged:\s*true\b/.test(line),
  },
  {
    id: "k8s-host-namespace",
    severity: "high",
    title: "Pod shares a host namespace",
    explanation:
      "hostNetwork, hostPID or hostIPC lets the pod see the node's processes or network.",
    impact: "A compromised pod can sniff traffic or attack other workloads on the node.",
    test: (line) => /^\s*host(Network|PID|IPC):\s*true\b/.test(line),
  },
  {
    id: "k8s-dangerous-capability",
    severity: "high",
    title: "Dangerous Linux capability added",
    explanation: "Adding SYS_ADMIN or ALL capabilities removes most container isolation.",
    impact: "A compromised container can escape to the host.",
    test: (line, context) =>
      /^\s*-\s*["']?(SYS_ADMIN|ALL|NET_ADMIN|SYS_PTRACE)["']?\s*$/.test(line) &&
      near(context, /^\s*add:/, 4),
  },
  {
    id: "k8s-privilege-escalation",
    severity: "medium",
    title: "Privilege escalation allowed",
    explanation:
      "`allowPrivilegeEscalation: true` lets processes gain more privileges than their parent.",
    impact: "A setuid binary or exploit can become root in the container.",
    test: (line) => /^\s*allowPrivilegeEscalation:\s*true\b/.test(line),
  },
  {
    id: "k8s-run-as-root",
    severity: "medium",
    title: "Container runs as root",
    explanation: "`runAsUser: 0` runs the container process as root.",
    impact: "A compromised process has root inside the container.",
    test: (line) => /^\s*runAsUser:\s*0\b/.test(line),
  },
  {
    id: "k8s-host-path",
    severity: "medium",
    title: "hostPath volume",
    explanation: "A hostPath volume mounts a directory from the node into the pod.",
    impact: "The pod can read or change files on the node.",
    test: (line) => /^\s*hostPath:\s*$/.test(line),
  },
  {
    id: "k8s-latest-image",
    severity: "low",
    title: "Image is not pinned",
    explanation: "The container image uses `latest` or no tag.",
    impact: "Deployments are not reproducible and can roll out unreviewed images.",
    test: (line) => {
      const image = /^\s*-?\s*image:\s*["']?([^"'\s]+)/.exec(line)?.[1];
      if (image === undefined || image.includes("@") || image.includes("{{")) {
        return false;
      }
      const lastSegment = image.split("/").at(-1) ?? image;
      return !lastSegment.includes(":") || lastSegment.endsWith(":latest");
    },
  },
];

const TERRAFORM_RULES: ReadonlyArray<LineRule> = [
  {
    id: "tf-open-ingress",
    severity: "high",
    title: "Ingress open to the internet",
    explanation: "An ingress rule allows traffic from 0.0.0.0/0 or ::/0.",
    impact: "Anyone on the internet can reach this port.",
    test: (line, context) =>
      /["'](0\.0\.0\.0\/0|::\/0)["']/.test(line) &&
      near(context, /ingress|from_port|type\s*=\s*"ingress"/, 12) &&
      !near(context, /egress/, 6),
  },
  {
    id: "tf-public-acl",
    severity: "high",
    title: "Public storage ACL",
    explanation: "The bucket ACL makes objects publicly readable or writable.",
    impact: "Anyone can read (or overwrite) the stored data.",
    test: (line) => /\bacl\s*=\s*"(public-read|public-read-write|authenticated-read)"/.test(line),
  },
  {
    id: "tf-publicly-accessible",
    severity: "high",
    title: "Database is publicly accessible",
    explanation: "`publicly_accessible = true` gives the database a public endpoint.",
    impact: "The database is exposed to brute force and exploits from the internet.",
    test: (line) => /\bpublicly_accessible\s*=\s*true\b/.test(line),
  },
  {
    id: "tf-encryption-off",
    severity: "medium",
    title: "Encryption at rest is turned off",
    explanation: "Storage encryption is explicitly disabled.",
    impact: "Data on disk or in snapshots is readable if storage leaks.",
    test: (line) => /\b(storage_)?encrypted\s*=\s*false\b/.test(line),
  },
  {
    id: "tf-wildcard-iam",
    severity: "high",
    title: "IAM policy grants every action",
    explanation: "The policy allows the `*` action.",
    impact: "Whoever holds this role can do anything the account can.",
    test: (line) =>
      /("Action"\s*:\s*"\*"|\bactions\s*=\s*\[\s*"\*"\s*\]|"Action"\s*:\s*\[\s*"\*"\s*\])/.test(
        line,
      ),
  },
];

const UNTRUSTED_EXPRESSION =
  /\$\{\{\s*github\.(event\.(issue|pull_request|comment|review|review_comment|discussion|head_commit|commits|pages)\b[^}]*\.(title|body|message|name|label|ref|head_ref|email)|head_ref)\s*\}\}/;

const inRunBlock = (context: RuleContext): boolean => {
  const line = context.lines[context.index] ?? "";
  if (/^\s*(-\s*)?run:/.test(line)) {
    return true;
  }
  const indent = /^\s*/.exec(line)?.[0].length ?? 0;
  for (let index = context.index - 1; index >= 0; index -= 1) {
    const previous = context.lines[index] ?? "";
    if (previous.trim() === "") {
      continue;
    }
    const previousIndent = /^\s*/.exec(previous)?.[0].length ?? 0;
    if (previousIndent < indent) {
      return /^\s*(-\s*)?run:\s*[|>]/.test(previous);
    }
  }
  return false;
};

const ACTIONS_RULES: ReadonlyArray<LineRule> = [
  {
    id: "gha-pwn-request",
    severity: "critical",
    title: "pull_request_target checks out untrusted code",
    explanation:
      "The workflow runs on `pull_request_target` (with secrets and a write token) and checks out the PR's head.",
    impact: "Any fork can run code with the repository's secrets and write access.",
    test: (line, context) =>
      /github\.event\.pull_request\.head\.(sha|ref)|refs\/pull\/.*\/(head|merge)/.test(line) &&
      /^\s*pull_request_target\s*:|on:\s*\[?[^\]]*pull_request_target/m.test(context.content),
  },
  {
    id: "gha-script-injection",
    severity: "high",
    title: "Untrusted input interpolated into a script",
    explanation:
      "A `${{ github.event... }}` value someone outside the team controls (a title, body, or branch name) is pasted into a shell script.",
    impact: "A crafted PR title or branch name runs arbitrary commands in CI.",
    test: (line, context) => UNTRUSTED_EXPRESSION.test(line) && inRunBlock(context),
  },
  {
    id: "gha-unsecure-commands",
    severity: "high",
    title: "Deprecated unsafe workflow commands enabled",
    explanation: "`ACTIONS_ALLOW_UNSECURE_COMMANDS` re-enables set-env and add-path.",
    impact: "Log output can inject environment variables and hijack later steps.",
    test: (line) => /ACTIONS_ALLOW_UNSECURE_COMMANDS\s*:\s*["']?true/i.test(line),
  },
  {
    id: "gha-write-all",
    severity: "medium",
    title: "Workflow token can write everything",
    explanation: "`permissions: write-all` grants the token write access to every scope.",
    impact: "A compromised step can push code, create releases, or change settings.",
    test: (line) => /^\s*permissions:\s*write-all\b/.test(line),
  },
  {
    id: "gha-unpinned-action",
    severity: "medium",
    title: "Third-party action pinned to a branch",
    explanation: "The action is referenced by a branch, so its code can change at any time.",
    impact: "A compromised upstream branch runs in your CI with your secrets.",
    test: (line) => {
      const ref = /^\s*(-\s*)?uses:\s*["']?([^@\s"']+)@([^\s"'#]+)/.exec(line);
      const action = ref?.[2];
      const version = ref?.[3];
      return (
        action !== undefined &&
        version !== undefined &&
        !action.startsWith("actions/") &&
        !action.startsWith("github/") &&
        !action.startsWith("./") &&
        /^(main|master|dev|develop|trunk|HEAD)$/.test(version)
      );
    },
  },
];

const RULES: Readonly<Record<IacKind, ReadonlyArray<LineRule>>> = {
  dockerfile: DOCKERFILE_RULES,
  kubernetes: KUBERNETES_RULES,
  terraform: TERRAFORM_RULES,
  "github-actions": ACTIONS_RULES,
};

/**
 * Pure: IaC findings in a file. With `onlyLines`, only lines in that set are checked
 * (the lines a pull request added); otherwise the whole file is.
 */
export const scanIac = (
  path: string,
  content: string,
  onlyLines?: ReadonlySet<number>,
): ReadonlyArray<IacFinding> => {
  const kind = iacKind(path, content);
  if (kind === undefined) {
    return [];
  }
  const lines = content.split(/\r?\n/);
  return lines.flatMap((line, index) => {
    if (onlyLines !== undefined && !onlyLines.has(index + 1)) {
      return [];
    }
    if (line.trimStart().startsWith("#") && kind !== "dockerfile") {
      return [];
    }
    const context = { lines, index, content };
    return RULES[kind]
      .filter((rule) => rule.test(line, context))
      .map((rule) => ({
        path,
        line: index + 1,
        ruleId: rule.id,
        kind,
        severity: rule.severity,
        title: rule.title,
        explanation: rule.explanation,
        impact: rule.impact,
      }));
  });
};

/** Pure: IaC findings on the lines a pull request added, given each file's new content. */
export const scanIacChanges = (
  files: ReadonlyArray<ChangedFile>,
  contents: ReadonlyMap<string, string>,
): ReadonlyArray<IacFinding> =>
  files.flatMap((file) => {
    const content = contents.get(file.path);
    if (content === undefined || file.status === "removed") {
      return [];
    }
    return scanIac(file.path, content, new Set(addedLines(file).map(({ line }) => line)));
  });

/** Pure: true when a path could hold IaC (content decides for YAML). */
export const mayBeIac = (path: string): boolean =>
  iacKind(path) !== undefined || /\.ya?ml$/.test(path);
