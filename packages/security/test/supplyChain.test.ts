import { describe, expect, test } from "bun:test";
import { defaultRepoConfig } from "@cucabot/config";
import { toChangedFile } from "@cucabot/github";
import { Effect } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import {
  SupplyChain,
  addedDependencies,
  advisorySeverity,
  editDistance,
  fixedVersion,
  isDependencyFile,
  isLockfile,
  licenseVerdict,
  newDirectDependencies,
  parseDependencyFile,
  scanIac,
  scanIacChanges,
  scanSecretsInFile,
  typosquatTarget,
  versionFromRange,
} from "../src/index.ts";

const names = (path: string, content: string) =>
  parseDependencyFile(path, content).map((dep) => `${dep.name}@${dep.version}`);

describe("dependency parsing", () => {
  test("package.json ranges resolve to their lowest version", () => {
    expect(versionFromRange("^1.2.3")).toBe("1.2.3");
    expect(versionFromRange(">=2 <3")).toBe("2");
    expect(versionFromRange("workspace:*")).toBeUndefined();
    expect(
      names(
        "package.json",
        JSON.stringify({
          dependencies: { react: "^18.3.1", local: "file:../x" },
          devDependencies: { vitest: "~2.0.0" },
        }),
      ),
    ).toEqual(["react@18.3.1", "vitest@2.0.0"]);
  });

  test("reads npm, yarn, pnpm and bun lockfiles", () => {
    expect(
      names(
        "package-lock.json",
        JSON.stringify({
          lockfileVersion: 3,
          packages: {
            "": { name: "app" },
            "node_modules/lodash": { version: "4.17.20" },
            "node_modules/a/node_modules/@scope/b": { version: "1.0.0" },
          },
        }),
      ),
    ).toEqual(["lodash@4.17.20", "@scope/b@1.0.0"]);
    expect(
      names(
        "yarn.lock",
        '"@babel/core@^7.0.0", "@babel/core@^7.1.0":\n  version "7.24.0"\n\nleft-pad@^1.0.0:\n  version "1.3.0"\n',
      ),
    ).toEqual(["@babel/core@7.24.0", "left-pad@1.3.0"]);
    expect(
      names(
        "pnpm-lock.yaml",
        "packages:\n\n  /lodash@4.17.21:\n    resolution: {}\n  '@types/node@20.1.0':\n",
      ),
    ).toEqual(["lodash@4.17.21", "@types/node@20.1.0"]);
    expect(
      names(
        "bun.lock",
        '{\n  "packages": {\n    "effect": ["effect@4.1.7", "", {}, "sha"],\n    "@types/bun": ["@types/bun@1.4.5", "", {}, "sha"],\n  }\n}',
      ),
    ).toEqual(["effect@4.1.7", "@types/bun@1.4.5"]);
  });

  test("reads Python, Go, Rust, Ruby and PHP files", () => {
    expect(names("requirements.txt", "Django==4.2.1\nrequests>=2.31 # http\n-e .\n")).toEqual([
      "django@4.2.1",
      "requests@2.31",
    ]);
    expect(
      names(
        "go.mod",
        "module x\n\nrequire (\n\tgithub.com/a/b v1.2.3 // indirect\n)\nrequire golang.org/x/net v0.1.0\n",
      ),
    ).toEqual(["github.com/a/b@v1.2.3", "golang.org/x/net@v0.1.0"]);
    expect(names("Cargo.lock", '[[package]]\nname = "serde"\nversion = "1.0.0"\n')).toEqual([
      "serde@1.0.0",
    ]);
    expect(
      names("Gemfile.lock", "GEM\n  specs:\n    rails (7.1.0)\n      actionpack (= 7.1.0)\n"),
    ).toEqual(["rails@7.1.0"]);
    expect(
      names(
        "composer.lock",
        JSON.stringify({ packages: [{ name: "laravel/framework", version: "v10.0.0" }] }),
      ),
    ).toEqual(["laravel/framework@10.0.0"]);
    expect(isDependencyFile("node_modules/x/package.json")).toBe(false);
    expect(isDependencyFile("README.md")).toBe(false);
    expect(isLockfile("bun.lock")).toBe(true);
    expect(isLockfile("pnpm-lock.yaml")).toBe(true);
    expect(isLockfile("package.json")).toBe(false);
  });

  test("diffs report added and upgraded dependencies, and new direct ones", () => {
    const base = JSON.stringify({ dependencies: { react: "^18.2.0", zod: "^3.0.0" } });
    const head = JSON.stringify({
      dependencies: { react: "^18.3.1", zod: "^3.0.0", raect: "1.0.0" },
    });
    expect(addedDependencies("package.json", base, head).map((dep) => dep.name)).toEqual([
      "react",
      "raect",
    ]);
    expect(newDirectDependencies("package.json", base, head).map((dep) => dep.name)).toEqual([
      "raect",
    ]);
  });
});

describe("supply chain checks", () => {
  test("fetches later advisories and reports missing details without losing other fixes", async () => {
    const vulns = Array.from({ length: 105 }, (_, i) => ({ id: `GHSA-${i}` }));
    const http = HttpClient.make((request) =>
      Effect.sync(() => {
        const id = request.url.split("/").at(-1);
        const body =
          id === "querybatch"
            ? { results: [{ vulns }] }
            : {
                id,
                summary: "Advisory " + id,
                database_specific: { severity: "CRITICAL" },
                affected: [
                  {
                    package: { name: "pkg", ecosystem: "npm" },
                    ranges: [{ type: "SEMVER", events: [{ introduced: "0" }, { fixed: "2.0.0" }] }],
                  },
                ],
              };
        return HttpClientResponse.fromWeb(
          request,
          Response.json(body, { status: id === "GHSA-1" ? 500 : 200 }),
        );
      }),
    );
    const report = await Effect.runPromise(
      Effect.gen(function* () {
        const service = yield* SupplyChain;
        return yield* service.check({
          dependencies: [
            { path: "bun.lock", name: "pkg", version: "1.0.0", direct: false, ecosystem: "npm" },
          ],
          newDirect: [],
          settings: defaultRepoConfig.security,
        });
      }).pipe(
        Effect.provide(SupplyChain.layerNoDeps),
        Effect.provideService(HttpClient.HttpClient, http),
      ),
    );
    expect(report.findings).toHaveLength(105);
    expect(report.findings.find((item) => item.advisoryId === "GHSA-104")).toMatchObject({
      severity: "critical",
      blocking: true,
      fixedIn: "2.0.0",
    });
    expect(report.findings.find((item) => item.advisoryId === "GHSA-1")?.detail).toContain(
      "Severity unavailable",
    );
    expect(report.notes.join(" ")).toContain("1 of 105");
  });

  test("typosquats are one edit or a separator away from a popular package", () => {
    expect(editDistance("raect", "react")).toBe(1);
    expect(typosquatTarget("npm", "raect")).toBe("react");
    expect(typosquatTarget("npm", "lodahs")).toBe("lodash");
    expect(typosquatTarget("npm", "react_dom")).toBe("react-dom");
    expect(typosquatTarget("npm", "preact")).toBeUndefined();
    expect(typosquatTarget("npm", "@types/react")).toBeUndefined();
    expect(typosquatTarget("PyPI", "reqeusts")).toBe("requests");
    expect(typosquatTarget("npm", "my-internal-lib")).toBeUndefined();
  });

  test("license policy uses SPDX prefixes and respects OR expressions", () => {
    const settings = defaultRepoConfig.security;
    expect(licenseVerdict("AGPL-3.0-only", settings)).toBe("denied");
    expect(licenseVerdict("MIT OR AGPL-3.0", settings)).toBe("ok");
    expect(licenseVerdict(undefined, settings)).toBe("unknown");
    expect(licenseVerdict("GPL-3.0", { licenseDeny: [], licenseAllow: ["MIT", "Apache"] })).toBe(
      "not-allowed",
    );
    expect(licenseVerdict("Apache-2.0", { licenseDeny: [], licenseAllow: ["MIT", "Apache"] })).toBe(
      "ok",
    );
  });

  test("OSV severities map to cucabot's scale and malware is critical", () => {
    expect(advisorySeverity({ id: "MAL-2024-1" })).toBe("critical");
    expect(advisorySeverity({ id: "GHSA-1", database_specific: { severity: "MODERATE" } })).toBe(
      "medium",
    );
    expect(advisorySeverity({ id: "GHSA-2", database_specific: { severity: "HIGH" } })).toBe(
      "high",
    );
  });

  test("fixedVersion selects the fix for the matching release branch and never suggests a downgrade", () => {
    const grpcVuln = {
      id: "GHSA-5375-pq7m-f5r2",
      affected: [
        {
          package: { name: "@grpc/grpc-js" },
          ranges: [{ type: "SEMVER", events: [{ introduced: "0" }, { fixed: "1.9.16" }] }],
        },
        {
          package: { name: "@grpc/grpc-js" },
          ranges: [{ type: "SEMVER", events: [{ introduced: "1.13.0" }, { fixed: "1.13.5" }] }],
        },
        {
          package: { name: "@grpc/grpc-js" },
          ranges: [{ type: "SEMVER", events: [{ introduced: "1.14.0" }, { fixed: "1.14.4" }] }],
        },
      ],
    };
    expect(fixedVersion(grpcVuln, "@grpc/grpc-js", "1.14.0", "npm")).toBe("1.14.4");
    expect(fixedVersion(grpcVuln, "@grpc/grpc-js", "1.13.2", "npm")).toBe("1.13.5");
    expect(fixedVersion(grpcVuln, "@grpc/grpc-js", "1.9.10", "npm")).toBe("1.9.16");
    expect(fixedVersion(grpcVuln, "@grpc/grpc-js", "1.14.4", "npm")).toBeUndefined();

    const nextVuln = {
      id: "GHSA-2464-fhr4-w9xw",
      affected: [
        {
          package: { name: "next" },
          ranges: [
            {
              type: "SEMVER",
              events: [
                { introduced: "10.0.0" },
                { fixed: "15.5.28" },
                { introduced: "16.0.0" },
                { fixed: "16.4.1" },
              ],
            },
            { type: "GIT", events: [{ introduced: "0" }, { fixed: "deadbeef" }] },
          ],
        },
      ],
    };
    expect(fixedVersion(nextVuln, "next", "16.2.12", "npm")).toBe("16.4.1");
    expect(fixedVersion(nextVuln, "next", "15.5.0", "npm")).toBe("15.5.28");
    expect(fixedVersion(nextVuln, "next", "16.4.6", "npm")).toBeUndefined();
    expect(fixedVersion(nextVuln, "next", "15.5.28", "npm")).toBeUndefined();
    expect(fixedVersion(nextVuln, "next", "15.9.0", "npm")).toBeUndefined();
    expect(fixedVersion(nextVuln, "next", "16.4.1-rc.1", "npm")).toBe("16.4.1");
    expect(fixedVersion(nextVuln, "next", "unparseable", "npm")).toBeUndefined();
  });
});

describe("infrastructure-as-code checks", () => {
  test("Dockerfile rules", () => {
    const findings = scanIac(
      "Dockerfile",
      [
        "FROM node AS build",
        "FROM build",
        "FROM alpine:3.20",
        "USER root",
        "RUN curl -fsSL https://x.sh | bash",
        "ENV API_KEY=abc123",
        "ENV HOME=${HOME}",
      ].join("\n"),
    );
    expect(findings.map((item) => `${item.line}:${item.ruleId}`)).toEqual([
      "1:docker-unpinned-image",
      "4:docker-root-user",
      "5:docker-curl-pipe-shell",
      "6:docker-secret-env",
    ]);
  });

  test("GitHub Actions rules catch pwn requests and script injection", () => {
    const workflow = [
      "on:",
      "  pull_request_target:",
      "jobs:",
      "  build:",
      "    steps:",
      "      - uses: actions/checkout@v4",
      "        with:",
      "          ref: ${{ github.event.pull_request.head.sha }}",
      "      - uses: someone/tool@main",
      "      - run: |",
      '          echo "${{ github.event.pull_request.title }}"',
      "      - name: ok",
      "        if: ${{ github.event.pull_request.title != '' }}",
    ].join("\n");
    const findings = scanIac(".github/workflows/ci.yml", workflow);
    expect(findings.map((item) => `${item.line}:${item.ruleId}`)).toEqual([
      "8:gha-pwn-request",
      "9:gha-unpinned-action",
      "11:gha-script-injection",
    ]);
    expect(findings[0]?.severity).toBe("critical");
  });

  test("Kubernetes and Terraform rules", () => {
    const pod =
      "apiVersion: v1\nkind: Pod\nspec:\n  hostNetwork: true\n  containers:\n    - image: nginx\n      securityContext:\n        privileged: true\n";
    expect(scanIac("k8s/pod.yaml", pod).map((item) => item.ruleId)).toEqual([
      "k8s-host-namespace",
      "k8s-latest-image",
      "k8s-privileged",
    ]);
    expect(scanIac("config.yaml", "privileged: true\n")).toEqual([]);
    const tf =
      'resource "aws_security_group_rule" "x" {\n  type = "ingress"\n  cidr_blocks = ["0.0.0.0/0"]\n}\nresource "aws_s3_bucket_acl" "b" {\n  acl = "public-read"\n}\n';
    expect(scanIac("main.tf", tf).map((item) => item.ruleId)).toEqual([
      "tf-open-ingress",
      "tf-public-acl",
    ]);
  });

  test("pull request scans only look at added lines", () => {
    const file = toChangedFile({
      filename: "Dockerfile",
      status: "modified",
      additions: 1,
      deletions: 0,
      patch: "@@ -1,1 +1,2 @@\n USER root\n+RUN chmod 777 /app",
    });
    const findings = scanIacChanges(
      [file],
      new Map([["Dockerfile", "USER root\nRUN chmod 777 /app"]]),
    );
    expect(findings.map((item) => item.ruleId)).toEqual(["docker-chmod-777"]);
  });
});

describe("whole-file secret scanning", () => {
  test("reports line numbers and skips lockfiles", () => {
    const content = `a\nconst gh = "ghp_${"a".repeat(36)}";\n`;
    expect(scanSecretsInFile("src/x.ts", content).map((item) => item.line)).toEqual([2]);
    expect(scanSecretsInFile("yarn.lock", content)).toEqual([]);
  });
});
