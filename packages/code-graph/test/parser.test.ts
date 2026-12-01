import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { isTestFile, languageFor } from "../src/languages.ts";
import { Parser } from "../src/Parser.ts";
import { resolveImport } from "../src/resolve.ts";

const parse = (path: string, source: string) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const parser = yield* Parser;
      const language = languageFor(path);
      if (language === undefined) {
        throw new Error(`no language for ${path}`);
      }
      return yield* parser.parse(path, language.id, source);
    }).pipe(Effect.provide(Parser.layer)),
  );

describe("Parser", () => {
  test("typescript symbols, imports, calls and heritage", async () => {
    const facts = await parse(
      "src/service.ts",
      [
        'import { db } from "./db";',
        'export * from "./types";',
        "export class UserService extends BaseService {",
        "  find(id: string) {",
        "    return db.query(id);",
        "  }",
        "}",
        "export const helper = (x: number) => format(x);",
        "interface Options { a: string }",
        "type Id = string;",
      ].join("\n"),
    );
    expect(
      facts.symbols.map((symbol) => [symbol.name, symbol.kind, symbol.parent, symbol.exported]),
    ).toEqual([
      ["UserService", "class", null, true],
      ["find", "method", "UserService", false],
      ["helper", "function", null, true],
      ["Options", "interface", null, false],
      ["Id", "type", null, false],
    ]);
    expect(facts.imports.map((reference) => reference.name)).toEqual(["./db", "./types"]);
    expect(facts.calls).toContainEqual({ name: "query", line: 5, fromSymbol: "find" });
    expect(facts.calls).toContainEqual({ name: "format", line: 8, fromSymbol: "helper" });
    expect(facts.extends.map((reference) => reference.name)).toEqual(["BaseService"]);
  });

  test("python classes, methods and imports", async () => {
    const facts = await parse(
      "app/models.py",
      [
        "from .base import Base",
        "import os",
        "class User(Base):",
        "    def save(self):",
        "        os.write(1)",
      ].join("\n"),
    );
    expect(facts.symbols.map((symbol) => [symbol.name, symbol.kind, symbol.parent])).toEqual([
      ["User", "class", null],
      ["save", "method", "User"],
    ]);
    expect(facts.imports.map((reference) => reference.name)).toEqual([".base", "os"]);
    expect(facts.extends.map((reference) => reference.name)).toEqual(["Base"]);
    expect(facts.calls.map((call) => call.name)).toEqual(["write"]);
  });

  test("go, java and rust queries compile and extract", async () => {
    const go = await parse(
      "pkg/api/server.go",
      [
        "package api",
        'import "github.com/acme/app/pkg/db"',
        "func Serve() { db.Open() }",
        "type Server struct{}",
      ].join("\n"),
    );
    expect(go.symbols.map((symbol) => [symbol.name, symbol.exported])).toEqual([
      ["Serve", true],
      ["Server", true],
    ]);
    expect(go.imports.map((reference) => reference.name)).toEqual(["github.com/acme/app/pkg/db"]);

    const java = await parse(
      "src/main/java/com/acme/App.java",
      [
        "import com.acme.util.Strings;",
        "public class App extends Base {",
        '  public void run() { Strings.trim("x"); }',
        "}",
      ].join("\n"),
    );
    expect(java.symbols.map((symbol) => symbol.name)).toEqual(["App", "run"]);
    expect(java.imports.map((reference) => reference.name)).toEqual(["com.acme.util.Strings"]);

    const rust = await parse(
      "src/lib.rs",
      [
        "use crate::db::pool;",
        'pub fn start() { pool::open(); println!("x"); }',
        "struct Config;",
      ].join("\n"),
    );
    expect(rust.symbols.map((symbol) => [symbol.name, symbol.exported])).toEqual([
      ["start", true],
      ["Config", false],
    ]);
    const rustCalls = rust.calls.map((call) => call.name);
    expect(rustCalls).toContain("open");
    expect(rustCalls).toContain("println");
  });
});

describe("languages", () => {
  test("ignores vendored and declaration files", () => {
    expect(languageFor("node_modules/x/index.js")).toBeUndefined();
    expect(languageFor("src/types.d.ts")).toBeUndefined();
    expect(languageFor("src/app.tsx")?.id).toBe("tsx");
  });

  test("detects test files", () => {
    expect(isTestFile("src/a.test.ts")).toBe(true);
    expect(isTestFile("pkg/db_test.go")).toBe(true);
    expect(isTestFile("tests/test_models.py")).toBe(true);
    expect(isTestFile("src/a.ts")).toBe(false);
  });
});

describe("resolveImport", () => {
  const files = new Set([
    "src/db.ts",
    "src/types/index.ts",
    "app/base.py",
    "pkg/db/db.go",
    "src/main/java/com/acme/util/Strings.java",
    "src/db/pool.rs",
  ]);

  test("resolves relative js/ts imports with extension and index fallbacks", () => {
    expect(resolveImport("typescript", "src/service.ts", "./db", files)).toBe("src/db.ts");
    expect(resolveImport("typescript", "src/service.ts", "./db.js", files)).toBe("src/db.ts");
    expect(resolveImport("typescript", "src/service.ts", "./types", files)).toBe(
      "src/types/index.ts",
    );
    expect(resolveImport("typescript", "src/service.ts", "react", files)).toBeUndefined();
  });

  test("resolves python, go, java and rust", () => {
    expect(resolveImport("python", "app/models.py", ".base", files)).toBe("app/base.py");
    expect(resolveImport("go", "pkg/api/server.go", "github.com/acme/app/pkg/db", files)).toBe(
      "pkg/db/db.go",
    );
    expect(
      resolveImport("java", "src/main/java/com/acme/App.java", "com.acme.util.Strings", files),
    ).toBe("src/main/java/com/acme/util/Strings.java");
    expect(resolveImport("rust", "src/lib.rs", "crate::db::pool", files)).toBe("src/db/pool.rs");
  });
});
