#!/usr/bin/env bun
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BRAND } from "../packages/contract/src/brand.ts";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(scriptDir, "..");
const entryPoint = resolve(rootDir, "apps/cli/src/main.ts");

interface ReleaseTarget {
  readonly bunTarget: string;
  readonly assetName: string;
}

const RELEASE_TARGETS: ReadonlyArray<ReleaseTarget> = [
  { bunTarget: "bun-darwin-arm64", assetName: `${BRAND.cliCommand}-darwin-arm64` },
  { bunTarget: "bun-darwin-x64", assetName: `${BRAND.cliCommand}-darwin-x64` },
  { bunTarget: "bun-linux-x64", assetName: `${BRAND.cliCommand}-linux-x64` },
  { bunTarget: "bun-linux-arm64", assetName: `${BRAND.cliCommand}-linux-arm64` },
  { bunTarget: "bun-windows-x64", assetName: `${BRAND.cliCommand}-windows-x64.exe` },
];

const flagValue = (argv: ReadonlyArray<string>, name: string): string | undefined => {
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i] ?? "";
    if (token === name) {
      return argv[i + 1];
    }
    if (token.startsWith(`${name}=`)) {
      return token.slice(name.length + 1);
    }
  }
  return undefined;
};

const sha256File = (filePath: string): string =>
  createHash("sha256").update(readFileSync(filePath)).digest("hex");

const buildBundle = async (outfile: string): Promise<void> => {
  mkdirSync(dirname(outfile), { recursive: true });
  const result = await Bun.build({
    entrypoints: [entryPoint],
    target: "bun",
    format: "esm",
    minify: true,
    sourcemap: "none",
  });
  if (!result.success) {
    for (const log of result.logs) {
      process.stderr.write(`${log.message}\n`);
    }
    throw new Error("CLI bundle build failed");
  }
  const [artifact] = result.outputs;
  if (artifact === undefined) {
    throw new Error("CLI bundle produced no output artifact");
  }
  const raw = await artifact.text();
  const withoutShebang = raw.startsWith("#!") ? raw.slice(raw.indexOf("\n") + 1) : raw;
  const normalized = `#!/usr/bin/env bun\n${withoutShebang.replaceAll("\r\n", "\n")}`;
  const finalContent = normalized.endsWith("\n") ? normalized : `${normalized}\n`;
  writeFileSync(outfile, finalContent, "utf8");
  try {
    chmodSync(outfile, 0o755);
  } catch {
    // Best-effort on Windows filesystems.
  }
  process.stdout.write(
    `Built standalone CLI bundle: ${outfile} (${Buffer.byteLength(finalContent)} bytes)\n`,
  );
};

const compileBinary = (outfile: string, target?: string): void => {
  mkdirSync(dirname(outfile), { recursive: true });
  const args = [
    process.execPath,
    "build",
    entryPoint,
    "--compile",
    "--minify",
    ...(target === undefined ? [] : ["--target", target]),
    "--outfile",
    outfile,
  ];
  const proc = Bun.spawnSync(args, {
    cwd: rootDir,
    stdout: "inherit",
    stderr: "inherit",
  });
  if (proc.exitCode !== 0) {
    throw new Error(`CLI binary compilation failed (exit ${proc.exitCode})`);
  }
  if (!outfile.endsWith(".exe")) {
    try {
      chmodSync(outfile, 0o755);
    } catch {
      // Best-effort on Windows filesystems.
    }
  }
  process.stdout.write(`Built standalone CLI binary: ${outfile}\n`);
};

const buildReleaseMatrix = (outdir: string): void => {
  mkdirSync(outdir, { recursive: true });
  const checksumLines: Array<string> = [];
  for (const item of RELEASE_TARGETS) {
    const outfile = resolve(outdir, item.assetName);
    compileBinary(outfile, item.bunTarget);
    checksumLines.push(`${sha256File(outfile)}  ${item.assetName}`);
  }
  const sumsPath = resolve(outdir, "SHA256SUMS.txt");
  writeFileSync(sumsPath, `${checksumLines.join("\n")}\n`, "utf8");
  process.stdout.write(`Wrote release checksums: ${sumsPath}\n`);
};

const main = async () => {
  const argv = Bun.argv.slice(2);
  const wantsBundle = argv.includes("--bundle");
  const wantsCompile = argv.includes("--compile");
  const wantsMatrix = argv.includes("--release-matrix");

  if (!wantsBundle && !wantsCompile && !wantsMatrix) {
    throw new Error("Specify one of: --bundle, --compile, or --release-matrix");
  }

  if (wantsBundle) {
    const outfile = resolve(
      rootDir,
      flagValue(argv, "--outfile") ?? `apps/cli/bin/${BRAND.cliCommand}.js`,
    );
    await buildBundle(outfile);
  }

  if (wantsCompile) {
    const target = flagValue(argv, "--target");
    const isWindows = target?.includes("windows") ?? process.platform === "win32";
    const defaultName = `${BRAND.cliCommand}${isWindows ? ".exe" : ""}`;
    const outfile = resolve(
      rootDir,
      flagValue(argv, "--outfile") ?? `apps/cli/dist/${defaultName}`,
    );
    compileBinary(outfile, target);
  }

  if (wantsMatrix) {
    const outdir = resolve(rootDir, flagValue(argv, "--outdir") ?? "apps/cli/dist/release");
    buildReleaseMatrix(outdir);
  }
};

await main();
