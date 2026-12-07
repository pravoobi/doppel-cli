/**
 * Posts a doppel report to a pull request: one summary comment, updated in place on every push,
 * plus inline review comments on drift that falls inside the diff. Inline comments are
 * de-duplicated by a hidden key, so re-runs don't repeat themselves.
 */

import fs from "node:fs"
import path from "node:path"
import { readSource } from "../fix/source.js"
import { toMarkdown } from "../report/markdown.js"
import type { Finding, Report } from "../report/types.js"
import { GitHubError, type GitHubClient } from "./client.js"
import { SUMMARY_MARKER, findingKey, inlineBody, markerKey, suggestionLines, type InlineKind } from "./comments.js"
import { addedLines, hunkContaining, newSideRanges, type LineRange } from "./diff.js"

const MAX_COMMENT_CHARS = 60_000 // GitHub's limit is 65,536; leave room for the footer.

export type PostOptions = {
  client: GitHubClient
  report: Report
  /** The repository's root on disk; finding paths are made relative to it for GitHub. */
  repoRoot: string
  prNumber: number
  headSha: string
  inline: boolean
  log: (message: string) => void
}

export type PostResult = {
  summary: "created" | "updated"
  inline: { posted: number; suggestions: number; alreadyPosted: number; untouched: number }
}

export function summaryBody(report: Report): string {
  let md = toMarkdown(report)
  if (md.length > MAX_COMMENT_CHARS) {
    md = `${md.slice(0, MAX_COMMENT_CHARS)}\n\n…truncated. The full report is in this run's job summary.\n`
  }
  return `${md}\n${SUMMARY_MARKER}\n`
}

async function upsertSummary(opts: PostOptions): Promise<"created" | "updated"> {
  const { client, prNumber } = opts
  const body = summaryBody(opts.report)
  const comments = await client.paginate<{ id: number; body?: string }>(`${client.repoPath}/issues/${prNumber}/comments`)
  const existing = comments.find((c) => c.body?.includes(SUMMARY_MARKER))
  if (existing) {
    await client.request("PATCH", `${client.repoPath}/issues/comments/${existing.id}`, { body })
    return "updated"
  }
  await client.request("POST", `${client.repoPath}/issues/${prNumber}/comments`, { body })
  return "created"
}

type ReviewComment = { path: string; body: string; line: number; side: "RIGHT"; start_line?: number; start_side?: "RIGHT" }

function planComment(
  repoPath: string,
  f: Finding,
  ranges: LineRange[],
  added: Set<number>,
  originalText: string | null
): ReviewComment | null {
  const touched: number[] = []
  for (let l = f.line; l <= f.endLine; l++) if (added.has(l)) touched.push(l)
  if (touched.length === 0) return null

  const fix = f.fix
  if (fix?.status === "verified" && fix.imports.length === 0 && originalText !== null && hunkContaining(ranges, f.line, f.endLine)) {
    const how: InlineKind = { kind: "suggestion", lines: suggestionLines(originalText, f) }
    const multi = f.endLine > f.line
    return {
      path: repoPath,
      body: inlineBody(repoPath, f, how),
      line: f.endLine,
      side: "RIGHT",
      ...(multi ? { start_line: f.line, start_side: "RIGHT" as const } : {}),
    }
  }
  // Anchor on the first line of the element this change touched; that line is in the diff.
  const how: InlineKind = fix?.status === "verified" ? { kind: "diff" } : { kind: "note" }
  return { path: repoPath, body: inlineBody(repoPath, f, how), line: touched[0], side: "RIGHT" }
}

async function postInline(opts: PostOptions): Promise<PostResult["inline"]> {
  const { client, prNumber, report } = opts
  const result = { posted: 0, suggestions: 0, alreadyPosted: 0, untouched: 0 }
  const drift = report.findings.filter((f) => f.status === "drift")
  if (drift.length === 0) return result

  const files = await client.paginate<{ filename: string; patch?: string }>(`${client.repoPath}/pulls/${prNumber}/files`)
  const rangesByFile = new Map(files.map((f) => [f.filename, f.patch ? newSideRanges(f.patch) : []]))
  const addedByFile = new Map(files.map((f) => [f.filename, f.patch ? addedLines(f.patch) : new Set<number>()]))
  const existing = await client.paginate<{ body?: string }>(`${client.repoPath}/pulls/${prNumber}/comments`)
  const posted = new Set(existing.map((c) => (c.body ? markerKey(c.body) : null)).filter((k): k is string => k !== null))

  const comments: ReviewComment[] = []
  for (const f of drift) {
    const abs = path.join(report.root, f.file)
    const repoPath = path.relative(opts.repoRoot, abs).replace(/\\/g, "/")
    if (posted.has(findingKey(repoPath, f))) {
      result.alreadyPosted++
      continue
    }
    const ranges = rangesByFile.get(repoPath) ?? []
    const original = fs.existsSync(abs) ? readSource(abs).text : null
    const comment = planComment(repoPath, f, ranges, addedByFile.get(repoPath) ?? new Set(), original)
    if (!comment) {
      result.untouched++
      continue
    }
    comments.push(comment)
    if (comment.body.includes("```suggestion")) result.suggestions++
  }
  if (comments.length === 0) return result

  try {
    await client.request("POST", `${client.repoPath}/pulls/${prNumber}/reviews`, {
      commit_id: opts.headSha,
      event: "COMMENT",
      body: `doppel found ${comments.length} hand-rolled design-system component${comments.length === 1 ? "" : "s"} in this change. Details are in the summary comment.`,
      comments,
    })
    result.posted = comments.length
  } catch (err) {
    // 422 means GitHub rejected a line position, typically because the checkout wasn't the PR's
    // head commit. The summary comment still has every finding.
    if (err instanceof GitHubError && err.status === 422) {
      opts.log(`Inline comments rejected by GitHub (${err.message}). Check out the PR head commit to enable them.`)
      result.suggestions = 0
      return result
    }
    throw err
  }
  return result
}

export async function postToPullRequest(opts: PostOptions): Promise<PostResult> {
  const summary = await upsertSummary(opts)
  const inline = opts.inline ? await postInline(opts) : { posted: 0, suggestions: 0, alreadyPosted: 0, untouched: 0 }
  return { summary, inline }
}
