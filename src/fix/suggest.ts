/**
 * For one drift finding: ask the strong model for a replacement, apply it in
 * memory, type-check the real file, and if that fails, repair once with the
 * errors and check again.
 */

import { migrateCandidate, repairMigration, type MigrateInput } from "../agent/migrate.js"
import type { Migration } from "../agent/schemas.js"
import { ConfigError } from "../errors.js"
import type { Llm } from "../llm/router.js"
import type { Fix } from "../report/types.js"
import type { DsComponent } from "../types.js"
import { applyPatch, unifiedDiff } from "./patch.js"
import type { TypeChecker } from "./verify.js"

export type SuggestInput = MigrateInput & {
  file: string
  relPath: string
  originalText: string
  span: { start: number; end: number }
  dsComponents: DsComponent[]
}

type Attempt = { migration: Migration; fix: Fix }

function evaluate(input: SuggestInput, checker: TypeChecker, migration: Migration, repaired: boolean): Fix {
  const patched = applyPatch(input.originalText, input.span, migration.replacementJsx, input.dsComponents)
  const syntax = patched.syntaxErrors.map((e) => `syntax error in the replacement: ${e}`)
  // Only a hint for the repair prompt: a tag can be legitimately defined inside a function, which
  // the import scan doesn't see, so the type-check (not this list) decides pass or fail.
  const hints = patched.unresolvedTags.map((t) => `<${t}> is not a design-system component and isn't imported in this file`)
  const base = {
    replacement: patched.replacement,
    imports: patched.imports,
    diff: unifiedDiff(input.relPath, input.originalText, patched.text),
    notes: migration.notes,
    confidence: migration.confidence,
    repaired,
    span: input.span,
  }
  if (syntax.length > 0) return { ...base, status: "failed", errors: syntax }
  const result = checker.check(input.file, patched.text)
  return { ...base, status: result.status, errors: result.status === "failed" ? [...result.newErrors, ...hints] : [] }
}

export async function suggestFix(llm: Llm, checker: TypeChecker, input: SuggestInput): Promise<Fix> {
  let first: Attempt
  try {
    const migration = await migrateCandidate(llm, input)
    first = { migration, fix: evaluate(input, checker, migration, false) }
  } catch (err) {
    if (err instanceof ConfigError) throw err
    return errorFix(input, (err as Error).message)
  }
  if (first.fix.status !== "failed") return first.fix

  try {
    const repaired = await repairMigration(llm, { ...input, previous: first.migration, errors: first.fix.errors })
    return evaluate(input, checker, repaired, true)
  } catch (err) {
    if (err instanceof ConfigError) throw err
    return { ...first.fix, repaired: true, errors: [...first.fix.errors, `repair failed: ${(err as Error).message}`] }
  }
}

function errorFix(input: SuggestInput, message: string): Fix {
  return {
    status: "error",
    replacement: "",
    imports: [],
    diff: "",
    notes: "",
    confidence: 0,
    repaired: false,
    errors: [message],
    span: input.span,
  }
}
