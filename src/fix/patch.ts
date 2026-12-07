/**
 * Turns a model-written replacement into an exact file edit: the candidate's
 * character span is replaced (never whole lines, since an element can share a
 * line with other code), the replacement is re-indented to fit, and imports are
 * computed from the design-system index instead of trusted from the model.
 * Pure text in, text out; no disk access.
 */

import { createTwoFilesPatch } from "diff"
import { IndentationText, Node, NewLineKind, Project, QuoteKind, SyntaxKind, type SourceFile } from "ts-morph"
import type { DsComponent } from "../types.js"

/** Leading whitespace of the line containing `offset`. */
export function lineIndentAt(text: string, offset: number): string {
  const lineStart = text.lastIndexOf("\n", offset - 1) + 1
  return text.slice(lineStart).match(/^[ \t]*/)?.[0] ?? ""
}

/**
 * The element is inserted where the original began, so its first line needs no
 * indent; continuation lines get their common indent replaced by `baseIndent`,
 * keeping their relative nesting.
 */
export function reindent(replacement: string, baseIndent: string): string {
  const lines = replacement.replace(/\r\n/g, "\n").trim().split("\n")
  if (lines.length === 1) return lines[0]
  const rest = lines.slice(1)
  const common = Math.min(...rest.filter((l) => l.trim()).map((l) => l.match(/^[ \t]*/)![0].length))
  return [lines[0], ...rest.map((l) => (l.trim() ? baseIndent + l.slice(common) : ""))].join("\n")
}

function inMemoryProject(sample: string): Project {
  const usesSingleQuotes = /^import[^\n]*from\s+'/m.test(sample)
  return new Project({
    useInMemoryFileSystem: true,
    compilerOptions: { jsx: 4 /* Preserve */ },
    manipulationSettings: {
      quoteKind: usesSingleQuotes ? QuoteKind.Single : QuoteKind.Double,
      newLineKind: sample.includes("\r\n") ? NewLineKind.CarriageReturnLineFeed : NewLineKind.LineFeed,
      indentationText: IndentationText.TwoSpaces,
    },
  })
}

const WRAP_START = "const __doppel = (\n"
const WRAP_END = "\n)\n"

/** The quote character most string literals in a file use; double when there are none. */
export function preferredQuote(text: string): '"' | "'" {
  const sf = inMemoryProject("").createSourceFile("__style.tsx", text)
  let single = 0
  let double = 0
  sf.forEachDescendant((node) => {
    if (Node.isStringLiteral(node)) node.getText().startsWith("'") ? single++ : double++
  })
  return single > double ? "'" : '"'
}

/**
 * The migrate prompt asks for single-quoted JSX attributes (a double quote inside a JSON string
 * value is where models truncate output). Left as is, that rewrites untouched attributes and
 * strings in a double-quoted file, burying the real change in quote-only diff lines. This puts
 * every string literal back in the file's style wherever the value allows it.
 */
export function matchQuoteStyle(replacement: string, quote: '"' | "'"): string {
  const sf = inMemoryProject("").createSourceFile("__quotes.tsx", `${WRAP_START}${replacement}${WRAP_END}`)
  const literals: Node[] = []
  sf.forEachDescendant((node) => {
    if (Node.isStringLiteral(node)) literals.push(node)
  })
  for (const node of literals.reverse()) {
    const text = node.getText()
    if (text.startsWith(quote)) continue
    const inner = text.slice(1, -1)
    // Only a plain swap: values that contain the target quote or any escape keep their quotes.
    if (inner.includes(quote) || inner.includes("\\")) continue
    node.replaceWithText(`${quote}${inner}${quote}`)
  }
  const full = sf.getFullText()
  return full.slice(WRAP_START.length, full.length - WRAP_END.length)
}

/** Root names of every JSX tag in a snippet (`Card.Header` counts as `Card`), plus any syntax errors. */
export function jsxTagNames(jsx: string): { tags: string[]; syntaxErrors: string[] } {
  const project = inMemoryProject("")
  const sf = project.createSourceFile("__snippet.tsx", `${WRAP_START}${jsx}${WRAP_END}`)
  const tags = new Set<string>()
  sf.forEachDescendant((node) => {
    if (Node.isJsxOpeningElement(node) || Node.isJsxSelfClosingElement(node)) {
      tags.add(node.getTagNameNode().getText().split(".")[0])
    }
  })
  const syntaxErrors = project
    .getProgram()
    .getSyntacticDiagnostics(sf)
    .map((d) => (typeof d.getMessageText() === "string" ? (d.getMessageText() as string) : "syntax error"))
  return { tags: [...tags].filter((t) => /^[A-Z]/.test(t)), syntaxErrors }
}

/** Module-level names a JSX tag could refer to without a new import. */
function namesInScope(sf: SourceFile): Set<string> {
  const names = new Set<string>()
  for (const d of sf.getImportDeclarations()) {
    const def = d.getDefaultImport()
    if (def) names.add(def.getText())
    const ns = d.getNamespaceImport()
    if (ns) names.add(ns.getText())
    for (const n of d.getNamedImports()) names.add((n.getAliasNode() ?? n.getNameNode()).getText())
  }
  for (const f of sf.getFunctions()) if (f.getName()) names.add(f.getName()!)
  for (const c of sf.getClasses()) if (c.getName()) names.add(c.getName()!)
  for (const v of sf.getVariableDeclarations()) names.add(v.getName())
  return names
}

/** Identifiers referenced outside import declarations. */
function usedNames(sf: SourceFile): Set<string> {
  // Not forEachDescendant with traversal.skip(): in ts-morph 28 that ended the whole walk at the
  // first import, so nothing after it was collected.
  return new Set(
    sf
      .getDescendantsOfKind(SyntaxKind.Identifier)
      .filter((id) => !id.getFirstAncestorByKind(SyntaxKind.ImportDeclaration))
      .map((id) => id.getText())
  )
}

/**
 * Removes named imports the edit made unused: used before, not after. Imports that were already
 * unused are left alone; tidying them isn't this tool's call.
 */
function removeImportsMadeUnused(sf: SourceFile, usedBefore: Set<string>) {
  const usedAfter = usedNames(sf)
  for (const decl of sf.getImportDeclarations()) {
    for (const named of decl.getNamedImports()) {
      const local = (named.getAliasNode() ?? named.getNameNode()).getText()
      if (usedBefore.has(local) && !usedAfter.has(local)) named.remove()
    }
    // A declaration left with nothing imported (and not a side-effect import originally) goes too.
    if (decl.getNamedImports().length === 0 && !decl.getDefaultImport() && !decl.getNamespaceImport() && decl.getImportClause()) {
      decl.remove()
    }
  }
}

function addNamedImport(sf: SourceFile, name: string, moduleSpecifier: string): void {
  const existing = sf
    .getImportDeclarations()
    .find((d) => d.getModuleSpecifierValue() === moduleSpecifier && !d.isTypeOnly() && !d.getNamespaceImport())
  if (existing) {
    existing.addNamedImport(name)
    return
  }
  const imports = sf.getImportDeclarations()
  // Read the style before inserting; afterwards the new declaration would count as a sample.
  const semicolons = usesSemicolons(sf)
  // After the last import; with none, after leading directives so "use client" stays first.
  let index = 0
  if (imports.length > 0) {
    index = imports[imports.length - 1].getChildIndex() + 1
  } else {
    const statements = sf.getStatements()
    while (index < statements.length && /^\s*["']use (client|server)["'];?\s*$/.test(statements[index].getText())) index++
  }
  const declaration = sf.insertImportDeclaration(index, { namedImports: [name], moduleSpecifier })
  if (!semicolons && declaration.getText().endsWith(";")) {
    declaration.replaceWithText(declaration.getText().slice(0, -1))
  }
}

/** Follow the file's own style: its existing imports if it has any, otherwise its statements. */
function usesSemicolons(sf: SourceFile): boolean {
  const imports = sf.getImportDeclarations().filter((d) => d.getText().length > 0)
  const sample = imports.length > 0 ? imports : sf.getStatements()
  const withSemicolon = sample.filter((s) => s.getText().trimEnd().endsWith(";")).length
  return withSemicolon * 2 >= sample.length && withSemicolon > 0
}

export type PatchResult = {
  /** Full file text after the edit. */
  text: string
  /** The replacement as inserted (re-indented). */
  replacement: string
  /** Import statements added or extended, as they now read. */
  imports: string[]
  /** Component tags the replacement uses that neither the file nor the design system provides. */
  unresolvedTags: string[]
  syntaxErrors: string[]
}

export type Edit = { span: { start: number; end: number }; replacementJsx: string }

/**
 * Applies one or more edits to a file. Replacements go in bottom-up, so an
 * earlier edit never shifts the offsets of one still to apply, and imports are
 * added once at the end for every edit together (adding them per edit would
 * shift every offset below the import block). Overlapping edits throw: two
 * candidates claiming the same characters is an upstream bug, not something to
 * resolve silently.
 */
export function applyPatches(originalText: string, edits: Edit[], dsComponents: DsComponent[]): PatchResult {
  const sorted = [...edits].sort((a, b) => b.span.start - a.span.start)
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].span.end > sorted[i - 1].span.start) {
      throw new Error(`overlapping edits at offsets ${sorted[i].span.start} and ${sorted[i - 1].span.start}`)
    }
  }

  let spliced = originalText
  const replacements: string[] = []
  const tags = new Set<string>()
  const syntaxErrors: string[] = []
  const quote = preferredQuote(originalText)
  for (const edit of sorted) {
    const indented = reindent(edit.replacementJsx, lineIndentAt(originalText, edit.span.start))
    const parsed = jsxTagNames(indented)
    // Quote normalisation needs a parseable snippet; a broken one is reported as-is below.
    const replacement = parsed.syntaxErrors.length === 0 ? matchQuoteStyle(indented, quote) : indented
    parsed.tags.forEach((t) => tags.add(t))
    syntaxErrors.push(...parsed.syntaxErrors)
    replacements.unshift(replacement)
    spliced = spliced.slice(0, edit.span.start) + replacement + spliced.slice(edit.span.end)
  }

  const project = inMemoryProject(originalText)
  const usedBefore = usedNames(project.createSourceFile("__original.tsx", originalText))
  const sf = project.createSourceFile("__patched.tsx", spliced)
  removeImportsMadeUnused(sf, usedBefore)
  const inScope = namesInScope(sf)
  const byName = new Map(dsComponents.map((c) => [c.name, c]))
  const importedFrom = new Set<string>()
  const unresolvedTags: string[] = []

  for (const tag of tags) {
    if (inScope.has(tag)) continue
    const component = byName.get(tag)
    if (!component) {
      unresolvedTags.push(tag)
      continue
    }
    addNamedImport(sf, tag, component.importPath)
    importedFrom.add(component.importPath)
    inScope.add(tag)
  }
  // Read each declaration once every name is in, so a module imported twice reads as one line.
  const imports = sf
    .getImportDeclarations()
    .filter((d) => importedFrom.has(d.getModuleSpecifierValue()) && !d.isTypeOnly() && !d.getNamespaceImport())
    .map((d) => d.getText())

  return {
    text: sf.getFullText(),
    replacement: replacements.join("\n"),
    imports,
    unresolvedTags,
    syntaxErrors,
  }
}

export function applyPatch(
  originalText: string,
  span: { start: number; end: number },
  replacementJsx: string,
  dsComponents: DsComponent[]
): PatchResult {
  return applyPatches(originalText, [{ span, replacementJsx }], dsComponents)
}

/** A unified diff with `a/` and `b/` paths, ready for `git apply` or a PR comment. */
export function unifiedDiff(relPath: string, before: string, after: string): string {
  const patch = createTwoFilesPatch(`a/${relPath}`, `b/${relPath}`, before, after, undefined, undefined, { context: 3 })
  return patch.slice(patch.indexOf("---"))
}
