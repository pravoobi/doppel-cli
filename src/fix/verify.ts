/**
 * Type-checks a patched file in place, inside the real repo, with its own
 * tsconfig. Checking the edit where it lives (not a snippet wrapped in a
 * standalone harness) means variables from the surrounding component simply
 * resolve; the hackathon version's standalone harness made half of all fixes
 * unverifiable for exactly that reason.
 *
 * Only errors the patch introduces count: the file's existing diagnostics are
 * the baseline, so a repo with unrelated type errors, or with no dependencies
 * installed, doesn't fail every fix.
 */

import fs from "node:fs"
import path from "node:path"
import { Project, ts, type Diagnostic, type SourceFile } from "ts-morph"

/**
 * - verified: no new type errors, with the repo's dependencies resolvable
 * - partial: no new type errors, but React's types couldn't be found, so props weren't checked
 * - failed: the patch introduces type errors
 */
export type VerificationStatus = "verified" | "partial" | "failed"

export type Verification = { status: VerificationStatus; newErrors: string[] }

function messageOf(d: Diagnostic): string {
  return ts.flattenDiagnosticMessageText(d.compilerObject.messageText, "\n")
}

function key(d: Diagnostic): string {
  return `${d.getCode()}:${messageOf(d)}`
}

function hasReactTypes(fromDir: string): boolean {
  let dir = path.resolve(fromDir)
  for (;;) {
    for (const pkg of ["@types/react", "react"]) {
      if (fs.existsSync(path.join(dir, "node_modules", pkg, "package.json"))) return true
    }
    const parent = path.dirname(dir)
    if (parent === dir) return false
    dir = parent
  }
}

type FileState = { project: Project; sf: SourceFile; original: string; baseline: Map<string, number> }

export class TypeChecker {
  private readonly files = new Map<string, FileState>()
  readonly depsInstalled: boolean

  constructor(private readonly root: string) {
    this.depsInstalled = hasReactTypes(root)
  }

  private load(file: string): FileState {
    let state = this.files.get(file)
    if (!state) {
      const tsConfigFilePath = path.join(this.root, "tsconfig.json")
      const project = new Project({
        tsConfigFilePath: fs.existsSync(tsConfigFilePath) ? tsConfigFilePath : undefined,
        skipAddingFilesFromTsConfig: true,
      })
      const sf = project.addSourceFileAtPath(file)
      project.resolveSourceFileDependencies()
      const baseline = new Map<string, number>()
      for (const d of sf.getPreEmitDiagnostics()) baseline.set(key(d), (baseline.get(key(d)) ?? 0) + 1)
      state = { project, sf, original: sf.getFullText(), baseline }
      this.files.set(file, state)
    }
    return state
  }

  check(file: string, patchedText: string): Verification {
    const state = this.load(file)
    state.sf.replaceWithText(patchedText)
    try {
      const remaining = new Map(state.baseline)
      const newErrors: string[] = []
      for (const d of state.sf.getPreEmitDiagnostics()) {
        if (d.getCategory() !== ts.DiagnosticCategory.Error) continue
        const k = key(d)
        const left = remaining.get(k) ?? 0
        if (left > 0) {
          remaining.set(k, left - 1)
          continue
        }
        newErrors.push(`line ${d.getLineNumber() ?? "?"}: TS${d.getCode()} ${messageOf(d)}`)
      }
      const status: VerificationStatus = newErrors.length > 0 ? "failed" : this.depsInstalled ? "verified" : "partial"
      return { status, newErrors }
    } finally {
      state.sf.replaceWithText(state.original)
    }
  }
}
