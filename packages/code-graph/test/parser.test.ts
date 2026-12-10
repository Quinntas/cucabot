import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { isTestFile, languageFor, unsupportedLanguageCounts } from "../src/languages.ts";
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

describe("Parser: C#, C/C++, PHP and Ruby", () => {
  test("csharp classes, methods, usings, calls and heritage", async () => {
    const facts = await parse(
      "src/App/Services/Billing.cs",
      [
        "using App.Models;",
        "namespace App.Services {",
        "  public class Billing : BaseService, IBilling {",
        "    public int Total(int x) { Helper(x); var t = new Invoice(); return db.Query(x); }",
        "    private void Hidden() {}",
        "  }",
        "  interface IBilling {}",
        "}",
      ].join("\n"),
    );
    expect(
      facts.symbols.map((symbol) => [symbol.name, symbol.kind, symbol.parent, symbol.exported]),
    ).toEqual([
      ["Billing", "class", null, true],
      ["Total", "method", "Billing", true],
      ["Hidden", "method", "Billing", false],
      ["IBilling", "interface", null, false],
    ]);
    expect(facts.imports.map((reference) => reference.name)).toEqual(["App.Models"]);
    expect(facts.calls.map((call) => call.name)).toEqual(["Helper", "Invoice", "Query"]);
    expect(facts.extends.map((reference) => reference.name)).toEqual(["BaseService", "IBilling"]);
  });

  test("c/c++ functions, classes, includes and calls", async () => {
    const facts = await parse(
      "src/engine/foo.cpp",
      [
        '#include "util/strings.h"',
        "#include <vector>",
        "class Foo : public Bar { public: void run(); };",
        "void Foo::run() { helper(); obj.go(); ns::make(); }",
        "static int helper() { return 1; }",
      ].join("\n"),
    );
    expect(facts.symbols.map((symbol) => [symbol.name, symbol.kind, symbol.exported])).toEqual([
      ["Foo", "class", true],
      ["run", "method", true],
      ["helper", "function", false],
    ]);
    expect(facts.imports.map((reference) => reference.name)).toEqual(["util/strings.h"]);
    expect(facts.calls.map((call) => call.name)).toEqual(["helper", "go", "make"]);
    expect(facts.extends.map((reference) => reference.name)).toEqual(["Bar"]);
    expect(languageFor("lib/c/core.c")?.id).toBe("cpp");
    expect(languageFor("include/core.h")?.id).toBe("cpp");
  });

  test("php classes, methods, uses, requires and calls", async () => {
    const facts = await parse(
      "app/Services/Billing.php",
      [
        "<?php",
        "namespace App\\Services;",
        "use App\\Models\\Invoice;",
        "require_once 'lib/helpers.php';",
        "class Billing extends Base {",
        "  public function total() { compute(); $this->sum(); self::round(); new Invoice(); }",
        "  private function hidden() {}",
        "}",
      ].join("\n"),
    );
    expect(
      facts.symbols.map((symbol) => [symbol.name, symbol.kind, symbol.parent, symbol.exported]),
    ).toEqual([
      ["Billing", "class", null, true],
      ["total", "method", "Billing", true],
      ["hidden", "method", "Billing", false],
    ]);
    expect(facts.imports.map((reference) => reference.name)).toEqual([
      "App\\Models\\Invoice",
      "lib/helpers.php",
    ]);
    expect(facts.calls.map((call) => call.name)).toEqual(["compute", "sum", "round", "Invoice"]);
    expect(facts.extends.map((reference) => reference.name)).toEqual(["Base"]);
  });

  test("ruby modules, classes, methods, requires and calls", async () => {
    const facts = await parse(
      "app/models/invoice.rb",
      [
        'require "billing/tax"',
        'require_relative "../lib/helper"',
        "module Billing",
        "  class Invoice < Base",
        "    def total",
        "      compute(items)",
        "    end",
        "    def self.build; end",
        "  end",
        "end",
      ].join("\n"),
    );
    expect(facts.symbols.map((symbol) => [symbol.name, symbol.kind, symbol.parent])).toEqual([
      ["Billing", "class", null],
      ["Invoice", "class", "Billing"],
      ["total", "method", "Invoice"],
      ["build", "method", "Invoice"],
    ]);
    expect(facts.imports.map((reference) => reference.name)).toEqual([
      "billing/tax",
      "../lib/helper",
    ]);
    expect(facts.calls.map((call) => call.name)).toContain("compute");
    expect(facts.extends.map((reference) => reference.name)).toEqual(["Base"]);
  });
});

describe("languages", () => {
  test("ignores vendored and declaration files", () => {
    expect(languageFor("node_modules/x/index.js")).toBeUndefined();
    expect(languageFor("src/types.d.ts")).toBeUndefined();
    expect(languageFor("src/app.tsx")?.id).toBe("tsx");
  });

  test("counts source files the grammars can't parse", () => {
    expect(
      unsupportedLanguageCounts([
        "app/src/Main.kt",
        "app/build.gradle.kts",
        "ios/App.swift",
        "vendor/lib/Thing.kt",
        "src/app.ts",
        "README.md",
      ]),
    ).toEqual([
      { language: "Kotlin", count: 2 },
      { language: "Swift", count: 1 },
    ]);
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
    "src/App/Models/Invoice.cs",
    "src/engine/util/strings.h",
    "include/core.h",
    "app/Models/Invoice.php",
    "lib/helpers.php",
    "lib/billing/tax.rb",
    "app/lib/helper.rb",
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

  test("resolves C#, C/C++, PHP and Ruby imports inside the repo", () => {
    expect(resolveImport("csharp", "src/App/Services/Billing.cs", "App.Models", files)).toBe(
      "src/App/Models/Invoice.cs",
    );
    expect(resolveImport("csharp", "src/App/Services/Billing.cs", "System.Text", files)).toBe(
      undefined,
    );
    expect(resolveImport("cpp", "src/engine/foo.cpp", "util/strings.h", files)).toBe(
      "src/engine/util/strings.h",
    );
    expect(resolveImport("cpp", "src/main.c", "core.h", files)).toBe("include/core.h");
    expect(resolveImport("php", "app/Services/Billing.php", "App\\Models\\Invoice", files)).toBe(
      "app/Models/Invoice.php",
    );
    expect(
      resolveImport("php", "app/Services/Billing.php", "Vendor\\Other\\Invoice", files),
    ).toBeUndefined();
    // `use Invoice;` names a global class, not app/Models/Invoice.php.
    expect(resolveImport("php", "app/Services/Billing.php", "Invoice", files)).toBeUndefined();
    expect(resolveImport("php", "app/Services/Billing.php", "lib/helpers.php", files)).toBe(
      "lib/helpers.php",
    );
    expect(resolveImport("ruby", "app/models/invoice.rb", "billing/tax", files)).toBe(
      "lib/billing/tax.rb",
    );
    expect(resolveImport("ruby", "app/models/invoice.rb", "../lib/helper", files)).toBe(
      "app/lib/helper.rb",
    );
    expect(resolveImport("ruby", "app/models/invoice.rb", "json", files)).toBeUndefined();
  });
});
