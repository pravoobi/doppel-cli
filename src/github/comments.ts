/**
 * Comment bodies for the pull request. Each carries a hidden marker so a re-run (every push to the
 * PR) updates or skips what's already there instead of posting duplicates.
 */

import crypto from "node:crypto"
import type { Finding } from "../report/types.js"

export const SUMMARY_MARKER = "<!-- doppel:summary -->"
const FINDING_MARKER = /<!-- doppel:finding:([0-9a-f]{16}) -->/

/** Stable across pushes: keyed by file, component and the element's source, not its line number. */
export function findingKey(repoPath: string, f: Finding): string {
  return crypto.createHash("sha1").update(`${repoPath}\n${f.component}\n${f.source}`).digest("hex").slice(0, 16)
}

export function markerKey(body: string): string | null {
  return body.match(FINDING_MARKER)?.[1] ?? null
}

/**
 * The full new content of lines `line`..`endLine` once the element's span is replaced: GitHub
 * suggestions replace whole lines, and the element may share its first or last line with other code.
 */
export function suggestionLines(originalText: string, f: Finding): string {
  const fix = f.fix!
  const lines = originalText.split("\n")
  const lineStart = lines.slice(0, f.line - 1).reduce((n, l) => n + l.length + 1, 0)
  const endLineEnd = lines.slice(0, f.endLine).reduce((n, l) => n + l.length + 1, 0) - 1
  const prefix = originalText.slice(lineStart, fix.span.start)
  const suffix = originalText.slice(fix.span.end, endLineEnd)
  return `${prefix}${fix.replacement}${suffix}`.replace(/\r$/gm, "")
}

function fence(code: string, lang: string): string {
  const longest = Math.max(2, ...(code.match(/`+/g) ?? []).map((m) => m.length))
  const ticks = "`".repeat(longest + 1)
  return `${ticks}${lang}\n${code.replace(/\n$/, "")}\n${ticks}`
}

export type InlineKind =
  | { kind: "suggestion"; lines: string }
  | { kind: "diff" }
  | { kind: "note" }

export function inlineBody(repoPath: string, f: Finding, how: InlineKind): string {
  const a = f.adjudication
  const out = [
    `**doppel:** this looks like a hand-rolled \`${f.component}\`${a?.risk ? ` (risk: ${a.risk})` : ""}.`,
    "",
  ]
  if (a?.rationale) out.push(a.rationale, "")
  if (a && a.unmappable.length > 0) out.push(`Not expressible with \`${f.component}\`: ${a.unmappable.map((u) => `\`${u}\``).join(", ")}`, "")

  const fix = f.fix
  if (how.kind === "suggestion" && fix) {
    out.push("Suggested change, type-checked in place with no new errors:", "", fence(how.lines, "suggestion"), "")
  } else if (how.kind === "diff" && fix) {
    const why = fix.imports.length > 0
      ? "It needs an import at the top of the file, which a one-click suggestion can't add, so here is the full change:"
      : "The full change:"
    out.push(`A fix type-checks in place with no new errors. ${why}`, "", fence(fix.diff, "diff"), "")
  } else if (fix?.status === "failed") {
    out.push("doppel's fix attempt didn't type-check, so none is suggested here.", "")
  }
  if (fix?.notes && how.kind !== "note") out.push(`<sub>${fix.notes}</sub>`, "")
  out.push(`<!-- doppel:finding:${findingKey(repoPath, f)} -->`)
  return out.join("\n")
}
