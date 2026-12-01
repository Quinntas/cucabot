export type LanguageId = "typescript" | "tsx" | "javascript" | "python" | "go" | "java" | "rust";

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
];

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

export const languageFor = (path: string): LanguageSpec | undefined => {
  if (
    path.endsWith(".d.ts") ||
    path.includes(".min.") ||
    path.split("/").some((part) => IGNORED_SEGMENTS.has(part))
  ) {
    return undefined;
  }
  const extension = extensionOf(path);
  return LANGUAGES.find((language) => language.extensions.includes(extension));
};

const TEST_PATTERNS: ReadonlyArray<RegExp> = [
  /\.(test|spec)\.[cm]?[jt]sx?$/,
  /(^|\/)__tests__\//,
  /(^|\/)tests?\//,
  /_test\.(go|py)$/,
  /(^|\/)test_[^/]+\.py$/,
  /Tests?\.java$/,
];

export const isTestFile = (path: string): boolean =>
  TEST_PATTERNS.some((pattern) => pattern.test(path));
