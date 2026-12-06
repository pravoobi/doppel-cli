/**
 * --fix: writes verified fixes to disk. All of a file's fixes are applied
 * together and the combined file is type-checked once more, because two fixes
 * that each pass alone can still conflict (a duplicated import, a shadowed
 * name). If the combination fails, that file is left untouched.
 */

import path from "node:path"
import type { Finding } from "../report/types.js"
import type { DsComponent } from "../types.js"
import { applyPatches } from "./patch.js"
import { readSource, writeSource } from "./source.js"
import type { TypeChecker } from "./verify.js"

export type WriteSummary = { written: number; skippedFiles: Array<{ file: string; reason: string }> }

export function writeVerifiedFixes(
  root: string,
  findings: Finding[],
  dsComponents: DsComponent[],
  checker: TypeChecker
): WriteSummary {
  const summary: WriteSummary = { written: 0, skippedFiles: [] }
  const byFile = new Map<string, Finding[]>()
  for (const f of findings) {
    if (f.fix?.status !== "verified") continue
    const list = byFile.get(f.file) ?? []
    list.push(f)
    byFile.set(f.file, list)
  }

  for (const [rel, list] of byFile) {
    const abs = path.join(root, rel)
    const { text: original, bom } = readSource(abs)
    // Nested drift (a hand-rolled badge inside a hand-rolled card) overlaps: keep the outer fix,
    // whose replacement already covers the inner element, and leave the inner one unwritten.
    const chosen: Finding[] = []
    for (const f of [...list].sort((a, b) => a.fix!.span.start - b.fix!.span.start || b.fix!.span.end - a.fix!.span.end)) {
      const last = chosen[chosen.length - 1]
      if (last && f.fix!.span.start < last.fix!.span.end) {
        f.fix!.notWritten = `inside the fix for ${last.file}:${last.line}, which replaces this element too; re-run doppel to check what remains`
        continue
      }
      chosen.push(f)
    }

    let combined
    try {
      combined = applyPatches(
        original,
        chosen.map((f) => ({ span: f.fix!.span, replacementJsx: f.fix!.replacement })),
        dsComponents
      )
    } catch (err) {
      const reason = (err as Error).message
      summary.skippedFiles.push({ file: rel, reason })
      for (const f of chosen) f.fix!.notWritten = reason
      continue
    }
    const check = checker.check(abs, combined.text)
    if (check.status !== "verified") {
      const reason = `this file's fixes conflict when combined: ${check.newErrors[0] ?? check.status}`
      summary.skippedFiles.push({ file: rel, reason })
      for (const f of chosen) f.fix!.notWritten = reason
      continue
    }
    writeSource(abs, combined.text, bom)
    for (const f of chosen) f.fix!.written = true
    summary.written += chosen.length
  }
  return summary
}
