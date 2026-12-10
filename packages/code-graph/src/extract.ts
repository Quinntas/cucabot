import type { SymbolKind } from "@cucabot/db";
import type { LanguageId } from "./languages.ts";

/** Minimal structural view of a tree-sitter capture, so extraction stays pure and testable. */
export interface CaptureView {
  readonly name: string;
  readonly text: string;
  readonly startLine: number;
  readonly endLine: number;
  /** Text of the first line of the captured node (used as the signature). */
  readonly firstLine: string;
  readonly parentType: string | undefined;
}

export interface MatchView {
  readonly captures: ReadonlyArray<CaptureView>;
}

export interface ExtractedSymbol {
  readonly name: string;
  readonly kind: SymbolKind;
  readonly parent: string | null;
  readonly startLine: number;
  readonly endLine: number;
  readonly exported: boolean;
  readonly signature: string;
}

export interface ExtractedReference {
  readonly name: string;
  readonly line: number;
}

export interface FileFacts {
  readonly symbols: ReadonlyArray<ExtractedSymbol>;
  readonly imports: ReadonlyArray<ExtractedReference>;
  readonly calls: ReadonlyArray<ExtractedReference & { readonly fromSymbol: string | null }>;
  readonly extends: ReadonlyArray<ExtractedReference>;
}

const SYMBOL_KINDS: ReadonlySet<string> = new Set([
  "function",
  "class",
  "method",
  "interface",
  "type",
  "variable",
]);

const isSymbolKind = (value: string): value is SymbolKind => SYMBOL_KINDS.has(value);

const stripQuotes = (text: string): string => text.replaceAll(/^["'`]|["'`]$/g, "");

const isExported = (language: LanguageId, name: string, definition: CaptureView): boolean => {
  switch (language) {
    case "typescript":
    case "tsx":
    case "javascript":
      return definition.parentType === "export_statement";
    case "python":
      return !name.startsWith("_");
    case "go":
      return /^[A-Z]/.test(name);
    case "java":
      return definition.firstLine.includes("public");
    case "rust":
      return definition.firstLine.trimStart().startsWith("pub");
    case "csharp":
      return /\b(public|internal)\b/.test(definition.firstLine);
    case "php":
      return !/\b(private|protected)\b/.test(definition.firstLine);
    case "cpp":
      return !definition.firstLine.trimStart().startsWith("static");
    case "ruby":
      return !name.startsWith("_");
  }
};

const contains = (outer: ExtractedSymbol, inner: ExtractedSymbol) =>
  outer !== inner &&
  outer.startLine <= inner.startLine &&
  outer.endLine >= inner.endLine &&
  (outer.startLine !== inner.startLine || outer.endLine !== inner.endLine);

/** Smallest symbol enclosing a line, if any. */
export const enclosingSymbol = (
  symbols: ReadonlyArray<ExtractedSymbol>,
  line: number,
): ExtractedSymbol | undefined =>
  symbols
    .filter((symbol) => symbol.startLine <= line && symbol.endLine >= line)
    .toSorted(
      (left, right) => left.endLine - left.startLine - (right.endLine - right.startLine),
    )[0];

const withParents = (symbols: ReadonlyArray<ExtractedSymbol>): ReadonlyArray<ExtractedSymbol> =>
  symbols.map((symbol) => {
    const owner = symbols
      .filter((candidate) => candidate.kind === "class" && contains(candidate, symbol))
      .toSorted((left, right) => right.startLine - left.startLine)[0];
    if (owner === undefined) {
      return symbol;
    }
    return {
      ...symbol,
      parent: owner.name,
      kind: symbol.kind === "function" ? "method" : symbol.kind,
    };
  });

const dedupe = <A>(items: ReadonlyArray<A>, key: (item: A) => string): ReadonlyArray<A> => [
  ...new Map(items.map((item) => [key(item), item])).values(),
];

/** Turns query matches into symbols, imports, calls and inheritance references. */
export const extractFacts = (
  language: LanguageId,
  matches: ReadonlyArray<MatchView>,
): FileFacts => {
  const symbols = withParents(
    dedupe(
      matches.flatMap((match): ReadonlyArray<ExtractedSymbol> => {
        const definition = match.captures.find((capture) => capture.name.startsWith("definition."));
        const name = match.captures.find((capture) => capture.name === "name");
        const kind = definition?.name.slice("definition.".length) ?? "";
        if (definition === undefined || name === undefined || !isSymbolKind(kind)) {
          return [];
        }
        return [
          {
            name: name.text,
            kind,
            parent: null,
            startLine: definition.startLine,
            endLine: definition.endLine,
            exported: isExported(language, name.text, definition),
            signature: definition.firstLine.trim().slice(0, 300),
          },
        ];
      }),
      (symbol) => `${symbol.name}:${symbol.startLine}`,
    ),
  );

  const referencesOf = (captureName: string) =>
    matches.flatMap((match) =>
      match.captures
        .filter((capture) => capture.name === captureName)
        .map((capture) => ({ name: stripQuotes(capture.text.trim()), line: capture.startLine })),
    );

  const calls = dedupe(referencesOf("call"), (call) => `${call.name}:${call.line}`).map((call) => ({
    ...call,
    fromSymbol: enclosingSymbol(symbols, call.line)?.name ?? null,
  }));

  return {
    symbols,
    imports: dedupe(referencesOf("import"), (reference) => reference.name),
    calls,
    extends: dedupe(referencesOf("extends"), (reference) => `${reference.name}:${reference.line}`),
  };
};
