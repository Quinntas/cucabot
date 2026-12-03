import { Language, Parser as TreeSitter, Query, type Node } from "@vscode/tree-sitter-wasm";
import { Context, Effect, Layer, Schema } from "effect";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { extractFacts, type FileFacts, type MatchView } from "./extract.ts";
import { LANGUAGES, type LanguageId, type LanguageSpec } from "./languages.ts";

export class ParseError extends Schema.TaggedError<ParseError>()("ParseError", {
  path: Schema.String,
  message: Schema.String,
}) {}

interface LoadedLanguage {
  readonly spec: LanguageSpec;
  readonly language: Language;
  readonly query: Query;
}

const wasmDirectory = (): string =>
  dirname(createRequire(import.meta.url).resolve("@vscode/tree-sitter-wasm"));

const toMatchView = (match: {
  readonly captures: ReadonlyArray<{ readonly name: string; readonly node: Node }>;
}): MatchView => ({
  captures: match.captures.map(({ name, node }) => ({
    name,
    text: node.text,
    startLine: node.startPosition.row + 1,
    endLine: node.endPosition.row + 1,
    firstLine: node.text.split("\n", 1)[0] ?? "",
    parentType: node.parent?.type,
  })),
});

/** Parses source files with tree-sitter (WASM) and extracts graph facts. */
export class Parser extends Context.Service<
  Parser,
  {
    parse(path: string, language: LanguageId, source: string): Effect.Effect<FileFacts, ParseError>;
    /** Returns true when the source parses cleanly without tree-sitter syntax errors. */
    isSyntaxValid?(
      path: string,
      language: LanguageId,
      source: string,
    ): Effect.Effect<boolean, ParseError>;
  }
>()("@cucabot/code-graph/Parser") {
  static readonly layer = Layer.effect(
    Parser,
    Effect.gen(function* () {
      const directory = wasmDirectory();
      yield* Effect.tryPromise({
        try: () => TreeSitter.init({ locateFile: (file: string) => join(directory, file) }),
        catch: (cause) => new ParseError({ path: "tree-sitter.wasm", message: String(cause) }),
      });
      const loaded = yield* Effect.forEach(LANGUAGES, (spec) =>
        Effect.tryPromise({
          try: async (): Promise<LoadedLanguage> => {
            const language = await Language.load(join(directory, spec.wasm));
            return { spec, language, query: new Query(language, spec.query) };
          },
          catch: (cause) => new ParseError({ path: spec.wasm, message: String(cause) }),
        }),
      );
      const byId = new Map(loaded.map((entry) => [entry.spec.id, entry]));

      const parse = (path: string, languageId: LanguageId, source: string) =>
        Effect.try({
          try: () => {
            const entry = byId.get(languageId);
            if (entry === undefined) {
              throw new Error(`Unsupported language ${languageId}`);
            }
            const parser = new TreeSitter();
            parser.setLanguage(entry.language);
            const tree = parser.parse(source);
            if (tree === null) {
              parser.delete();
              throw new Error("Parser returned no tree");
            }
            try {
              return extractFacts(languageId, entry.query.matches(tree.rootNode).map(toMatchView));
            } finally {
              tree.delete();
              parser.delete();
            }
          },
          catch: (cause) => new ParseError({ path, message: String(cause) }),
        });

      const isSyntaxValid = (path: string, languageId: LanguageId, source: string) =>
        Effect.try({
          try: () => {
            const entry = byId.get(languageId);
            if (entry === undefined) {
              return true;
            }
            const parser = new TreeSitter();
            parser.setLanguage(entry.language);
            const tree = parser.parse(source);
            if (tree === null) {
              parser.delete();
              return false;
            }
            try {
              return !tree.rootNode.hasError;
            } finally {
              tree.delete();
              parser.delete();
            }
          },
          catch: (cause) => new ParseError({ path, message: String(cause) }),
        });

      return Parser.of({ parse, isSyntaxValid });
    }),
  );
}
