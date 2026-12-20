import { describe, expect, test } from "bun:test";
import { defaultRepoConfig } from "@cucabot/config";
import { toChangedFile } from "@cucabot/github";
import { type DependencyCheckInput, emptyDependencyReport, SupplyChain } from "@cucabot/security";
import { Effect, Layer, Option } from "effect";
import { dependencyReport } from "../src/reviewer/extras.ts";

const runDependencyReport = (input: {
  readonly files: ReadonlyArray<{
    readonly filename: string;
    readonly status: "added" | "modified" | "removed" | "renamed";
  }>;
  readonly base: Readonly<Record<string, string>>;
  readonly head: Readonly<Record<string, string>>;
}) => {
  const seen: Array<DependencyCheckInput> = [];
  const supplyChainLayer = Layer.succeed(
    SupplyChain,
    SupplyChain.of({
      check: (checkInput) => {
        seen.push(checkInput);
        return Effect.succeed(emptyDependencyReport);
      },
    }),
  );
  return Effect.runPromise(
    dependencyReport({
      files: input.files.map((file) =>
        toChangedFile({
          filename: file.filename,
          status: file.status,
          additions: 1,
          deletions: 1,
        }),
      ),
      config: defaultRepoConfig,
      readBase: (path) => Effect.succeed(Option.fromUndefinedOr(input.base[path])),
      readHead: (path) => Effect.succeed(Option.fromUndefinedOr(input.head[path])),
    }).pipe(Effect.provide(supplyChainLayer)),
  ).then((report) => ({ report, checkInput: seen[0] }));
};

describe("dependencyReport", () => {
  test("swapping lockfile formats compares against removed lockfiles and ignores unchanged versions", async () => {
    const { checkInput, report } = await runDependencyReport({
      files: [
        { filename: "apps/frontend/package.json", status: "modified" },
        { filename: "bun.lock", status: "added" },
        { filename: "pnpm-lock.yaml", status: "removed" },
      ],
      base: {
        "apps/frontend/package.json": JSON.stringify({ dependencies: { react: "^19.0.0" } }),
        "pnpm-lock.yaml": [
          "packages:",
          "  vite@7.1.5:",
          "  '@grpc/grpc-js@1.14.0':",
          "  ioredis@5.7.0:",
        ].join("\n"),
      },
      head: {
        "apps/frontend/package.json": JSON.stringify({
          dependencies: { react: "^19.0.0" },
          devDependencies: { vite: "^7.1.5" },
        }),
        "bun.lock": [
          "{",
          '  "packages": {',
          '    "vite": ["vite@7.1.5", "", {}, "sha"],',
          '    "@grpc/grpc-js": ["@grpc/grpc-js@1.14.0", "", {}, "sha"],',
          '    "ioredis": ["ioredis@5.9.3", "", {}, "sha"],',
          "  }",
          "}",
        ].join("\n"),
      },
    });

    expect(
      checkInput?.dependencies.map((dep) => `${dep.name}@${dep.version} (${dep.path})`),
    ).toEqual(["ioredis@5.9.3 (bun.lock)"]);
    // Existing versions skip OSV, but newly declared packages still undergo license checks.
    expect(checkInput?.newDirect.map((dep) => dep.name)).toEqual(["vite"]);
    expect(report.dependenciesChanged).toBe(true);
  });

  test("a format-only swap does not change dependencies", async () => {
    const { checkInput, report } = await runDependencyReport({
      files: [
        { filename: "pnpm-lock.yaml", status: "removed" },
        { filename: "bun.lock", status: "added" },
      ],
      base: { "pnpm-lock.yaml": "packages:\n  zod@3.24.0:\n" },
      head: { "bun.lock": '  "zod": ["zod@3.24.0", "", {}, "sha"]' },
    });
    expect(checkInput).toBeUndefined();
    expect(report.dependenciesChanged).toBe(false);
  });

  test("an old version in another project cannot mask a new dependency", async () => {
    const { checkInput } = await runDependencyReport({
      files: [
        { filename: "apps/old/pnpm-lock.yaml", status: "removed" },
        { filename: "apps/new/bun.lock", status: "added" },
      ],
      base: { "apps/old/pnpm-lock.yaml": "packages:\n  zod@3.24.0:\n" },
      head: { "apps/new/bun.lock": '  "zod": ["zod@3.24.0", "", {}, "sha"]' },
    });
    expect(checkInput?.dependencies.map((dep) => dep.name)).toEqual(["zod"]);
  });

  test("deduplicates the same upgraded version across workspace manifests and lockfiles", async () => {
    const { checkInput } = await runDependencyReport({
      files: [
        { filename: "apps/frontend/package.json", status: "modified" },
        { filename: "apps/hera/package.json", status: "modified" },
        { filename: "pnpm-lock.yaml", status: "modified" },
      ],
      base: {
        "apps/frontend/package.json": JSON.stringify({ dependencies: { next: "16.0.7" } }),
        "apps/hera/package.json": JSON.stringify({ dependencies: { next: "16.0.7" } }),
        "pnpm-lock.yaml": "packages:\n  next@16.0.7:\n",
      },
      head: {
        "apps/frontend/package.json": JSON.stringify({ dependencies: { next: "16.2.12" } }),
        "apps/hera/package.json": JSON.stringify({ dependencies: { next: "16.2.12" } }),
        "pnpm-lock.yaml": "packages:\n  next@16.2.12:\n",
      },
    });

    expect(
      checkInput?.dependencies.map((dep) => `${dep.name}@${dep.version} (${dep.path})`),
    ).toEqual(["next@16.2.12 (apps/frontend/package.json)"]);
  });

  test("prioritizes lockfiles ahead of manifests when more than 12 dependency files change", async () => {
    const manifests = Array.from({ length: 14 }, (_, index) => ({
      filename: `apps/app-${String(index).padStart(2, "0")}/package.json`,
      status: "modified" as const,
    }));
    const base: Record<string, string> = {
      "pnpm-lock.yaml": "packages:\n  lodash@4.17.20:\n",
    };
    const head: Record<string, string> = {
      "bun.lock": [
        "{",
        '  "packages": {',
        '    "lodash": ["lodash@4.17.20", "", {}, "sha"],',
        '    "zod": ["zod@3.24.0", "", {}, "sha"],',
        "  }",
        "}",
      ].join("\n"),
    };
    for (const file of manifests) {
      base[file.filename] = JSON.stringify({ dependencies: {} });
      head[file.filename] = JSON.stringify({ dependencies: {} });
    }

    const { checkInput } = await runDependencyReport({
      files: [
        ...manifests,
        { filename: "bun.lock", status: "added" },
        { filename: "pnpm-lock.yaml", status: "removed" },
      ],
      base,
      head,
    });

    expect(checkInput?.dependencies.map((dep) => `${dep.name}@${dep.version}`)).toEqual([
      "zod@3.24.0",
    ]);
  });

  test("script-only package.json edits report dependenciesChanged=false, removals report true", async () => {
    const scriptsOnly = await runDependencyReport({
      files: [{ filename: "apps/frontend/package.json", status: "modified" }],
      base: {
        "apps/frontend/package.json": JSON.stringify({
          scripts: { check: "tsc" },
          dependencies: { react: "^19.0.0" },
        }),
      },
      head: {
        "apps/frontend/package.json": JSON.stringify({
          scripts: { check: "tsc -p tsconfig.typecheck.json" },
          dependencies: { react: "^19.0.0" },
        }),
      },
    });
    expect(scriptsOnly.checkInput).toBeUndefined();
    expect(scriptsOnly.report.dependenciesChanged).toBe(false);

    const rangeOnly = await runDependencyReport({
      files: [{ filename: "package.json", status: "modified" }],
      base: { "package.json": '{"dependencies":{"react":"^19.0.0"}}' },
      head: { "package.json": '{"dependencies":{"react":"~19.0.0"}}' },
    });
    expect(rangeOnly.report.dependenciesChanged).toBe(true);

    const removedDep = await runDependencyReport({
      files: [{ filename: "apps/frontend/package.json", status: "modified" }],
      base: {
        "apps/frontend/package.json": JSON.stringify({
          dependencies: { react: "^19.0.0", lodash: "^4.17.21" },
        }),
      },
      head: {
        "apps/frontend/package.json": JSON.stringify({
          dependencies: { react: "^19.0.0" },
        }),
      },
    });
    expect(removedDep.report.dependenciesChanged).toBe(true);
  });
});
