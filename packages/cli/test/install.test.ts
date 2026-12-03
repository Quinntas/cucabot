import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { BRAND, CLI_VERSION, DOC_TOPIC_IDS } from "@cucabot/contract";
import { Predicate } from "effect";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const repoRoot = resolve(import.meta.dir, "../../..");
const bundlePath = resolve(repoRoot, "apps/cli/bin", `${BRAND.cliCommand}.js`);
const buildScript = resolve(repoRoot, "scripts/build-cli.ts");
const skillInstaller = resolve(repoRoot, "skills", BRAND.name, "scripts/install.ts");

const cleanEnv = (extra: Readonly<Record<string, string>> = {}): Record<string, string> => {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) {
      env[key] = value;
    }
  }
  delete env[`${BRAND.envPrefix}_API_KEY`];
  delete env[`${BRAND.envPrefix}_API_URL`];
  return { ...env, ...extra };
};

const runCmd = async (
  cmd: ReadonlyArray<string>,
  options: {
    readonly cwd: string;
    readonly env?: Record<string, string>;
    readonly stdin?: string;
  },
) => {
  const proc = Bun.spawn([...cmd], {
    cwd: options.cwd,
    env: options.env ?? cleanEnv(),
    ...(options.stdin === undefined ? {} : { stdin: new TextEncoder().encode(options.stdin) }),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, stdout, stderr };
};

const platformAssetName = (): string => {
  const os =
    process.platform === "darwin" ? "darwin" : process.platform === "linux" ? "linux" : "windows";
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  return `${BRAND.cliCommand}-${os}-${arch}${os === "windows" ? ".exe" : ""}`;
};

const asRecord = (value: unknown): Readonly<Record<string, unknown>> =>
  Predicate.isObject(value) && !Array.isArray(value) ? value : {};

const asArray = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);

const verifyInstalledExecutable = async (executable: string, workDir: string) => {
  const xdgConfig = join(workDir, "xdg-config");
  mkdirSync(xdgConfig, { recursive: true });
  const env = cleanEnv({ XDG_CONFIG_HOME: xdgConfig });

  const version = await runCmd([executable, "--version"], { cwd: workDir, env });
  expect(version.stderr).toBe("");
  expect(version.exitCode).toBe(0);
  expect(version.stdout.trim()).toBe(`${BRAND.cliCommand} ${CLI_VERSION}`);

  const help = await runCmd([executable, "--help"], { cwd: workDir, env });
  expect(help.exitCode).toBe(0);
  expect(help.stdout).toContain(`${BRAND.cliCommand} docs`);

  const docsList = await runCmd([executable, "docs", "--list", "--json"], { cwd: workDir, env });
  expect(docsList.exitCode).toBe(0);
  const parsedList = asRecord(JSON.parse(docsList.stdout));
  const topicIds = asArray(parsedList["topics"]).map((item) => asRecord(item)["id"]);
  expect(topicIds).toEqual([...DOC_TOPIC_IDS]);

  const docsCli = await runCmd([executable, "docs", "cli"], { cwd: workDir, env });
  expect(docsCli.exitCode).toBe(0);
  expect(docsCli.stdout).toContain(`# ${BRAND.displayName} CLI Reference`);

  const status = await runCmd([executable, "status", "--json"], { cwd: workDir, env });
  expect(status.exitCode).toBe(1);
  expect(status.stderr).toBe("");
  expect(JSON.parse(status.stdout)).toEqual({ authenticated: false });

  // MCP stdio server works offline for initialize, tools/list, and cucabot_docs without auth.
  const mcpInput = [
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
    JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    JSON.stringify({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "cucabot_docs", arguments: { topic: "mcp", format: "markdown" } },
    }),
  ].join("\n");
  const mcp = await runCmd([executable, "mcp"], { cwd: workDir, env, stdin: `${mcpInput}\n` });
  expect(mcp.exitCode).toBe(0);
  const responses = mcp.stdout
    .trim()
    .split(/\r?\n/)
    .map((line) => asRecord(JSON.parse(line)));
  expect(responses).toHaveLength(3);
  expect(responses[0]).toMatchObject({
    id: 1,
    result: { serverInfo: { name: BRAND.cliCommand, version: CLI_VERSION } },
  });
  const listedTools = asArray(asRecord(responses[1]?.["result"])["tools"]).map(
    (item) => asRecord(item)["name"],
  );
  expect(listedTools).toContain("cucabot_docs");
  const docsContent = asRecord(asArray(asRecord(responses[2]?.["result"])["content"])[0]);
  expect(docsContent["type"]).toBe("text");
  expect(String(docsContent["text"])).toContain("# MCP Server for AI Coding Agents");
};

describe("CLI packaging & installation", () => {
  let scratchRoot = "";
  let compiledBinaryPath = "";

  beforeAll(async () => {
    scratchRoot = mkdtempSync(join(tmpdir(), "cucabot-install-tests-"));
    compiledBinaryPath = join(
      scratchRoot,
      "compiled",
      `${BRAND.cliCommand}${process.platform === "win32" ? ".exe" : ""}`,
    );
    const build = await runCmd(
      [process.execPath, buildScript, "--compile", "--outfile", compiledBinaryPath],
      { cwd: repoRoot },
    );
    expect(build.exitCode).toBe(0);
    expect(existsSync(compiledBinaryPath)).toBe(true);
  });

  afterAll(() => {
    if (scratchRoot !== "") {
      rmSync(scratchRoot, { recursive: true, force: true });
    }
  });

  it("ships a self-contained, up-to-date CLI bundle with zero workspace imports", async () => {
    expect(existsSync(bundlePath)).toBe(true);
    const committed = readFileSync(bundlePath, "utf8");
    expect(committed.startsWith("#!/usr/bin/env bun\n")).toBe(true);
    expect(committed).not.toContain('from"@cucabot/');
    expect(committed).not.toContain('from "@cucabot/');

    const freshPath = join(scratchRoot, "fresh-bundle.js");
    const rebuilt = await runCmd(
      [process.execPath, buildScript, "--bundle", "--outfile", freshPath],
      { cwd: repoRoot },
    );
    expect(rebuilt.exitCode).toBe(0);
    const fresh = readFileSync(freshPath, "utf8");
    expect(committed.replaceAll("\r\n", "\n")).toBe(fresh.replaceAll("\r\n", "\n"));
  });

  it("works after `bun install -g` from a GitHub-style tarball with zero node_modules or workspace packages", async () => {
    const stageDir = join(scratchRoot, "tarball-stage");
    const pkgDir = join(stageDir, "package");
    const bunHome = join(scratchRoot, "bun-home");
    const isolatedCwd = join(scratchRoot, "outside-cwd");
    mkdirSync(join(pkgDir, "apps", "cli", "bin"), { recursive: true });
    mkdirSync(bunHome, { recursive: true });
    mkdirSync(isolatedCwd, { recursive: true });

    // Reproduce what `bun install -g github:Quinntas/cucabot` gets: root package.json + bundled bin only.
    const rootPkg: unknown = JSON.parse(readFileSync(resolve(repoRoot, "package.json"), "utf8"));
    expect(rootPkg).toMatchObject({
      bin: { [BRAND.cliCommand]: `./apps/cli/bin/${BRAND.cliCommand}.js` },
    });
    copyFileSync(resolve(repoRoot, "package.json"), join(pkgDir, "package.json"));
    copyFileSync(bundlePath, join(pkgDir, "apps", "cli", "bin", `${BRAND.cliCommand}.js`));

    const tarballPath = join(scratchRoot, `${BRAND.cliCommand}.tgz`);
    const packed = await runCmd(["tar", "-czf", tarballPath, "-C", stageDir, "package"], {
      cwd: scratchRoot,
    });
    expect(packed.exitCode).toBe(0);
    expect(existsSync(tarballPath)).toBe(true);

    const install = await runCmd([process.execPath, "install", "-g", tarballPath], {
      cwd: isolatedCwd,
      env: cleanEnv({ BUN_INSTALL: bunHome }),
    });
    expect(install.stderr).not.toContain("error:");
    expect(install.exitCode).toBe(0);

    const globalBin = join(
      bunHome,
      "bin",
      `${BRAND.cliCommand}${process.platform === "win32" ? ".exe" : ""}`,
    );
    expect(existsSync(globalBin)).toBe(true);

    await verifyInstalledExecutable(globalBin, isolatedCwd);
  });

  it("runs the compiled standalone native binary outside the repository", async () => {
    const isolatedCwd = join(scratchRoot, "binary-cwd");
    mkdirSync(isolatedCwd, { recursive: true });
    await verifyInstalledExecutable(compiledBinaryPath, isolatedCwd);
  });

  it("compiles and installs a standalone binary via skills/cucabot/scripts/install.ts from local checkout", async () => {
    const isolatedCwd = join(scratchRoot, "skill-local-cwd");
    mkdirSync(isolatedCwd, { recursive: true });

    // Exercise a relative --install-dir invoked from outside the repository checkout.
    const res = await runCmd(
      [process.execPath, skillInstaller, "--force", "--install-dir", "rel-bin"],
      { cwd: isolatedCwd },
    );
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain("Ready:");
    expect(res.stdout).toContain(resolve(repoRoot, "apps/cli/src/main.ts"));

    const installed = join(
      isolatedCwd,
      "rel-bin",
      `${BRAND.cliCommand}${process.platform === "win32" ? ".exe" : ""}`,
    );
    expect(existsSync(installed)).toBe(true);
    await verifyInstalledExecutable(installed, isolatedCwd);
  });

  it("compiles a standalone binary via skills/cucabot/scripts/install.ts in a fresh checkout without node_modules", async () => {
    const freshCheckout = join(scratchRoot, "fresh-checkout");
    const installDir = join(scratchRoot, "fresh-checkout-bin");
    const isolatedCwd = join(scratchRoot, "fresh-checkout-cwd");
    mkdirSync(join(freshCheckout, "apps", "cli", "src"), { recursive: true });
    mkdirSync(join(freshCheckout, "apps", "cli", "bin"), { recursive: true });
    mkdirSync(join(freshCheckout, "skills", BRAND.name, "scripts"), { recursive: true });
    mkdirSync(isolatedCwd, { recursive: true });

    copyFileSync(resolve(repoRoot, "brand.config.json"), join(freshCheckout, "brand.config.json"));
    copyFileSync(
      resolve(repoRoot, "apps/cli/src/main.ts"),
      join(freshCheckout, "apps", "cli", "src", "main.ts"),
    );
    copyFileSync(bundlePath, join(freshCheckout, "apps", "cli", "bin", `${BRAND.cliCommand}.js`));
    copyFileSync(
      skillInstaller,
      join(freshCheckout, "skills", BRAND.name, "scripts", "install.ts"),
    );

    const res = await runCmd(
      [
        process.execPath,
        join(freshCheckout, "skills", BRAND.name, "scripts", "install.ts"),
        "--force",
        "--install-dir",
        installDir,
      ],
      { cwd: freshCheckout },
    );
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain(
      join(freshCheckout, "apps", "cli", "bin", `${BRAND.cliCommand}.js`),
    );
    const installed = join(
      installDir,
      `${BRAND.cliCommand}${process.platform === "win32" ? ".exe" : ""}`,
    );
    expect(existsSync(installed)).toBe(true);
    await verifyInstalledExecutable(installed, isolatedCwd);
  });

  it("downloads and verifies a prebuilt release binary and rejects checksum mismatches", async () => {
    const asset = platformAssetName();
    const binaryBytes = readFileSync(compiledBinaryPath);
    const validSha = createHash("sha256").update(binaryBytes).digest("hex");
    const brokenBytes = new TextEncoder().encode("not a valid executable");
    const brokenSha = createHash("sha256").update(brokenBytes).digest("hex");
    let mode: "valid" | "bad_sha" | "broken_bin" = "valid";

    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const { pathname } = new URL(request.url);
        if (pathname === `/${asset}`) {
          return new Response(mode === "broken_bin" ? brokenBytes : binaryBytes, {
            headers: { "content-type": "application/octet-stream" },
          });
        }
        if (pathname === "/SHA256SUMS.txt") {
          const sha =
            mode === "bad_sha" ? "0".repeat(64) : mode === "broken_bin" ? brokenSha : validSha;
          return new Response(`${sha}  ${asset}\n`, {
            headers: { "content-type": "text/plain; charset=utf-8" },
          });
        }
        return new Response("Not found", { status: 404 });
      },
    });

    try {
      const baseUrl = `http://127.0.0.1:${server.port}`;

      // Valid checksum installs cleanly via skills/cucabot/scripts/install.ts.
      const okDir = join(scratchRoot, "release-ok-bin");
      const okCwd = join(scratchRoot, "release-ok-cwd");
      mkdirSync(okCwd, { recursive: true });
      const okRes = await runCmd(
        [
          process.execPath,
          skillInstaller,
          "--remote",
          "--binary-only",
          "--force",
          "--install-dir",
          okDir,
          "--release-base-url",
          baseUrl,
        ],
        { cwd: okCwd },
      );
      expect(okRes.exitCode).toBe(0);
      const okBin = join(okDir, `${BRAND.cliCommand}${process.platform === "win32" ? ".exe" : ""}`);
      expect(existsSync(okBin)).toBe(true);
      await verifyInstalledExecutable(okBin, okCwd);

      // Platform shell installer (install.ps1 on Windows, install.sh on POSIX) also works end-to-end.
      const shellDir = join(scratchRoot, "shell-installer-bin");
      const shellCwd = join(scratchRoot, "shell-installer-cwd");
      mkdirSync(shellCwd, { recursive: true });
      if (process.platform === "win32") {
        const psRes = await runCmd(
          [
            "powershell",
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            resolve(repoRoot, "scripts/install.ps1"),
            "-InstallDir",
            shellDir,
            "-ReleaseBaseUrl",
            baseUrl,
            "-NoPathUpdate",
          ],
          { cwd: shellCwd },
        );
        expect(psRes.exitCode).toBe(0);
        const psBin = join(shellDir, `${BRAND.cliCommand}.exe`);
        expect(existsSync(psBin)).toBe(true);
        await verifyInstalledExecutable(psBin, shellCwd);

        // Re-running install.ps1 exercises the atomic upgrade replacement path.
        const psUpgrade = await runCmd(
          [
            "powershell",
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            resolve(repoRoot, "scripts/install.ps1"),
            "-InstallDir",
            shellDir,
            "-ReleaseBaseUrl",
            baseUrl,
            "-NoPathUpdate",
          ],
          { cwd: shellCwd },
        );
        expect(psUpgrade.exitCode).toBe(0);
        await verifyInstalledExecutable(psBin, shellCwd);
      } else {
        const shRes = await runCmd(["sh", resolve(repoRoot, "scripts/install.sh")], {
          cwd: shellCwd,
          env: cleanEnv({
            CUCABOT_INSTALL_DIR: shellDir,
            CUCABOT_RELEASE_BASE_URL: baseUrl,
          }),
        });
        expect(shRes.exitCode).toBe(0);
        const shBin = join(shellDir, BRAND.cliCommand);
        expect(existsSync(shBin)).toBe(true);
        await verifyInstalledExecutable(shBin, shellCwd);
      }

      // Checksum mismatch is rejected and nothing is installed.
      mode = "bad_sha";
      const badDir = join(scratchRoot, "release-bad-bin");
      const badRes = await runCmd(
        [
          process.execPath,
          skillInstaller,
          "--remote",
          "--binary-only",
          "--force",
          "--install-dir",
          badDir,
          "--release-base-url",
          baseUrl,
        ],
        { cwd: okCwd },
      );
      expect(badRes.exitCode).toBe(1);
      expect(badRes.stderr).toContain("Checksum mismatch");
      expect(
        existsSync(
          join(badDir, `${BRAND.cliCommand}${process.platform === "win32" ? ".exe" : ""}`),
        ),
      ).toBe(false);

      // Existing working binary is preserved if a checksum-valid replacement fails --version verification.
      mode = "broken_bin";
      const keepRes = await runCmd(
        [
          process.execPath,
          skillInstaller,
          "--remote",
          "--binary-only",
          "--force",
          "--install-dir",
          okDir,
          "--release-base-url",
          baseUrl,
        ],
        { cwd: okCwd },
      );
      expect(keepRes.exitCode).toBe(1);
      expect(keepRes.stderr).toContain("failed --version check");
      const stillWorks = await runCmd([okBin, "--version"], { cwd: okCwd });
      expect(stillWorks.exitCode).toBe(0);
      expect(stillWorks.stdout.trim()).toBe(`${BRAND.cliCommand} ${CLI_VERSION}`);
    } finally {
      void server.stop(true);
    }
  }, 30_000);
});
