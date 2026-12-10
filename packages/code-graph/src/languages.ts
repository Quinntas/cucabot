export type LanguageId =
  | "typescript"
  | "tsx"
  | "javascript"
  | "python"
  | "go"
  | "java"
  | "rust"
  | "csharp"
  | "cpp"
  | "php"
  | "ruby";

export interface LanguageSpec {
  readonly id: LanguageId;
  readonly wasm: string;
  readonly extensions: ReadonlyArray<string>;
  /**
   * Captures: `@definition.<kind>` + `@name` for symbols, `@import` for module
   * specifiers, `@call` for invoked names and `@extends` for base types.
   */
  readonly query: string;
}

const TS_COMMON = `
(function_declaration name: (identifier) @name) @definition.function
(generator_function_declaration name: (identifier) @name) @definition.function
(method_definition name: (property_identifier) @name) @definition.method
(lexical_declaration (variable_declarator name: (identifier) @name value: [(arrow_function) (function_expression)])) @definition.function
(import_statement source: (string) @import)
(export_statement source: (string) @import)
(call_expression function: (identifier) @call)
(call_expression function: (member_expression property: (property_identifier) @call))
(new_expression constructor: (identifier) @call)
`;

const TYPESCRIPT_QUERY = `${TS_COMMON}
(class_declaration name: (type_identifier) @name) @definition.class
(abstract_class_declaration name: (type_identifier) @name) @definition.class
(interface_declaration name: (type_identifier) @name) @definition.interface
(type_alias_declaration name: (type_identifier) @name) @definition.type
(class_heritage (extends_clause value: (identifier) @extends))
`;

const JAVASCRIPT_QUERY = `${TS_COMMON}
(class_declaration name: (identifier) @name) @definition.class
(class_heritage (identifier) @extends)
`;

const PYTHON_QUERY = `
(function_definition name: (identifier) @name) @definition.function
(class_definition name: (identifier) @name) @definition.class
(class_definition superclasses: (argument_list (identifier) @extends))
(import_statement name: (dotted_name) @import)
(import_from_statement module_name: (dotted_name) @import)
(import_from_statement module_name: (relative_import) @import)
(call function: (identifier) @call)
(call function: (attribute attribute: (identifier) @call))
`;

const GO_QUERY = `
(function_declaration name: (identifier) @name) @definition.function
(method_declaration name: (field_identifier) @name) @definition.method
(type_declaration (type_spec name: (type_identifier) @name type: (struct_type))) @definition.class
(type_declaration (type_spec name: (type_identifier) @name type: (interface_type))) @definition.interface
(import_spec path: (interpreted_string_literal) @import)
(call_expression function: (identifier) @call)
(call_expression function: (selector_expression field: (field_identifier) @call))
`;

const JAVA_QUERY = `
(class_declaration name: (identifier) @name) @definition.class
(interface_declaration name: (identifier) @name) @definition.interface
(method_declaration name: (identifier) @name) @definition.method
(constructor_declaration name: (identifier) @name) @definition.method
(import_declaration (scoped_identifier) @import)
(method_invocation name: (identifier) @call)
(object_creation_expression type: (type_identifier) @call)
(superclass (type_identifier) @extends)
`;

const RUST_QUERY = `
(function_item name: (identifier) @name) @definition.function
(struct_item name: (type_identifier) @name) @definition.class
(enum_item name: (type_identifier) @name) @definition.type
(trait_item name: (type_identifier) @name) @definition.interface
(use_declaration argument: (_) @import)
(call_expression function: (identifier) @call)
(call_expression function: (field_expression field: (field_identifier) @call))
(call_expression function: (scoped_identifier name: (identifier) @call))
(macro_invocation macro: (identifier) @call)
`;

const CSHARP_QUERY = `
(class_declaration name: (identifier) @name) @definition.class
(struct_declaration name: (identifier) @name) @definition.class
(record_declaration name: (identifier) @name) @definition.class
(interface_declaration name: (identifier) @name) @definition.interface
(enum_declaration name: (identifier) @name) @definition.type
(method_declaration name: (identifier) @name) @definition.method
(constructor_declaration name: (identifier) @name) @definition.method
(using_directive (qualified_name) @import)
(using_directive (identifier) @import)
(invocation_expression function: (identifier) @call)
(invocation_expression function: (member_access_expression name: (identifier) @call))
(object_creation_expression type: (identifier) @call)
(base_list (identifier) @extends)
`;

// C and C++ share the C++ grammar: plain C parses as a subset of it.
const CPP_QUERY = `
(function_definition declarator: (function_declarator declarator: (identifier) @name)) @definition.function
(function_definition declarator: (function_declarator declarator: (field_identifier) @name)) @definition.method
(function_definition declarator: (function_declarator declarator: (qualified_identifier name: (identifier) @name))) @definition.method
(class_specifier name: (type_identifier) @name body: (_)) @definition.class
(struct_specifier name: (type_identifier) @name body: (_)) @definition.class
(preproc_include path: (string_literal) @import)
(call_expression function: (identifier) @call)
(call_expression function: (field_expression field: (field_identifier) @call))
(call_expression function: (qualified_identifier name: (identifier) @call))
(base_class_clause (type_identifier) @extends)
`;

const PHP_QUERY = `
(function_definition name: (name) @name) @definition.function
(method_declaration name: (name) @name) @definition.method
(class_declaration name: (name) @name) @definition.class
(trait_declaration name: (name) @name) @definition.class
(interface_declaration name: (name) @name) @definition.interface
(namespace_use_clause (qualified_name) @import)
(require_expression (string (string_content) @import))
(require_once_expression (string (string_content) @import))
(include_expression (string (string_content) @import))
(include_once_expression (string (string_content) @import))
(function_call_expression function: (name) @call)
(member_call_expression name: (name) @call)
(scoped_call_expression name: (name) @call)
(object_creation_expression (name) @call)
(base_clause (name) @extends)
`;

const RUBY_QUERY = `
(method name: (identifier) @name) @definition.function
(singleton_method name: (identifier) @name) @definition.function
(class name: (constant) @name) @definition.class
(module name: (constant) @name) @definition.class
(superclass (constant) @extends)
((call method: (identifier) @_require arguments: (argument_list (string (string_content) @import)))
  (#match? @_require "^require(_relative)?$"))
(call method: (identifier) @call)
`;

export const LANGUAGES: ReadonlyArray<LanguageSpec> = [
  {
    id: "typescript",
    wasm: "tree-sitter-typescript.wasm",
    extensions: [".ts", ".mts", ".cts"],
    query: TYPESCRIPT_QUERY,
  },
  { id: "tsx", wasm: "tree-sitter-tsx.wasm", extensions: [".tsx"], query: TYPESCRIPT_QUERY },
  {
    id: "javascript",
    wasm: "tree-sitter-javascript.wasm",
    extensions: [".js", ".jsx", ".mjs", ".cjs"],
    query: JAVASCRIPT_QUERY,
  },
  { id: "python", wasm: "tree-sitter-python.wasm", extensions: [".py"], query: PYTHON_QUERY },
  { id: "go", wasm: "tree-sitter-go.wasm", extensions: [".go"], query: GO_QUERY },
  { id: "java", wasm: "tree-sitter-java.wasm", extensions: [".java"], query: JAVA_QUERY },
  { id: "rust", wasm: "tree-sitter-rust.wasm", extensions: [".rs"], query: RUST_QUERY },
  { id: "csharp", wasm: "tree-sitter-c-sharp.wasm", extensions: [".cs"], query: CSHARP_QUERY },
  {
    id: "cpp",
    wasm: "tree-sitter-cpp.wasm",
    extensions: [".c", ".h", ".cc", ".cpp", ".cxx", ".hh", ".hpp", ".hxx"],
    query: CPP_QUERY,
  },
  { id: "php", wasm: "tree-sitter-php.wasm", extensions: [".php"], query: PHP_QUERY },
  { id: "ruby", wasm: "tree-sitter-ruby.wasm", extensions: [".rb"], query: RUBY_QUERY },
];

/**
 * Common source extensions the bundled grammars can't parse yet. Files with these
 * extensions are still reviewed, just without code-graph context.
 */
export const UNSUPPORTED_SOURCE_EXTENSIONS: Readonly<Record<string, string>> = {
  ".kt": "Kotlin",
  ".kts": "Kotlin",
  ".swift": "Swift",
  ".scala": "Scala",
  ".dart": "Dart",
  ".ex": "Elixir",
  ".exs": "Elixir",
  ".m": "Objective-C",
  ".mm": "Objective-C",
};

const IGNORED_SEGMENTS = new Set([
  "node_modules",
  "vendor",
  "dist",
  "build",
  "out",
  "target",
  ".next",
  "__pycache__",
  "coverage",
]);

const extensionOf = (path: string): string => {
  const index = path.lastIndexOf(".");
  return index === -1 ? "" : path.slice(index).toLowerCase();
};

const isIgnoredPath = (path: string): boolean =>
  path.endsWith(".d.ts") ||
  path.includes(".min.") ||
  path.split("/").some((part) => IGNORED_SEGMENTS.has(part));

export const languageFor = (path: string): LanguageSpec | undefined => {
  if (isIgnoredPath(path)) {
    return undefined;
  }
  const extension = extensionOf(path);
  return LANGUAGES.find((language) => language.extensions.includes(extension));
};

/** Pure: source files per language the code graph can't parse, most files first. */
export const unsupportedLanguageCounts = (
  paths: ReadonlyArray<string>,
): ReadonlyArray<{ readonly language: string; readonly count: number }> => {
  const counts = new Map<string, number>();
  for (const path of paths) {
    const language = isIgnoredPath(path)
      ? undefined
      : UNSUPPORTED_SOURCE_EXTENSIONS[extensionOf(path)];
    if (language !== undefined) {
      counts.set(language, (counts.get(language) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([language, count]) => ({ language, count }))
    .toSorted(
      (left, right) => right.count - left.count || left.language.localeCompare(right.language),
    );
};

const TEST_PATTERNS: ReadonlyArray<RegExp> = [
  /\.(test|spec)\.[cm]?[jt]sx?$/,
  /(^|\/)__tests__\//,
  /(^|\/)tests?\//,
  /_test\.(go|py)$/,
  /(^|\/)test_[^/]+\.py$/,
  /Tests?\.java$/,
  /Tests?\.cs$/,
  /_spec\.rb$/,
  /_test\.(rb|cc|cpp)$/,
  /Test\.php$/,
];

export const isTestFile = (path: string): boolean =>
  TEST_PATTERNS.some((pattern) => pattern.test(path));
