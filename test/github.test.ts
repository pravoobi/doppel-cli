import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { GitHubClient } from "../src/github/client.js"
import { SUMMARY_MARKER, findingKey, inlineBody, suggestionLines } from "../src/github/comments.js"
import { addedLines, hunkContaining, lineInDiff, newSideRanges } from "../src/github/diff.js"
import { postToPullRequest } from "../src/github/post.js"
import type { Finding, Fix, Report } from "../src/report/types.js"

const PAGE = [
  "export function Page() {", // 1
  "  return (", // 2
  "    <div>", // 3
  '      <button className="rounded px-3 py-2" onClick={save}>', // 4
  "        Save", // 5
  "      </button>", // 6
  "    </div>", // 7
  "  )", // 8
  "}", // 9
  "",
].join("\n")
const ELEMENT = '<button className="rounded px-3 py-2" onClick={save}>\n        Save\n      </button>'

function fix(overrides: Partial<Fix> = {}): Fix {
  const start = PAGE.indexOf(ELEMENT)
  return {
    status: "verified",
    replacement: "<Button onClick={save}>\n        Save\n      </Button>",
    imports: [],
    diff: "--- a/app/page.tsx\n+++ b/app/page.tsx\n@@ -4,3 +4,3 @@\n-      <button\n+      <Button\n",
    notes: "Uses the default variant.",
    confidence: 0.9,
    repaired: false,
    errors: [],
    span: { start, end: start + ELEMENT.length },
    ...overrides,
  }
}

function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: "c1",
    status: "drift",
    file: "app/page.tsx",
    line: 4,
    endLine: 6,
    rootTag: "button",
    shortlist: ["Button"],
    component: "Button",
    importPath: "@/components/ui/button",
    triage: { confidence: 0.9, reason: "" },
    adjudication: { classification: "DRIFT", rationale: "Hand-rolled Button.", propMapping: [], unmappable: [], risk: "low" },
    source: ELEMENT,
    fix: fix(),
    ...overrides,
  }
}

function repoWith(findings: Finding[]): { report: Report; root: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "doppel-gh-"))
  fs.mkdirSync(path.join(root, "app"))
  fs.writeFileSync(path.join(root, "app/page.tsx"), PAGE)
  const report: Report = {
    tool: { name: "doppel", version: "0.0.0-test" },
    generatedAt: "2026-01-01T00:00:00.000Z",
    root,
    ds: "components/ui",
    mode: "llm",
    stats: {
      filesScanned: 1, componentsIndexed: 1, rawCandidates: 2, shortlisted: findings.length, filteredBeforeInference: 1,
      ignored: 0, triagedOut: 0, adjudicated: findings.length, drift: findings.length, intentional: 0, notDrift: 0, errors: 0,
    },
    findings,
  }
  return { report, root }
}

/** A one-hunk patch over lines 1..total of the new file, where `added` lines are additions. */
function patchAdding(total: number, added: number[]): string {
  const body = Array.from({ length: total }, (_, i) => (added.includes(i + 1) ? "+line" : " line"))
  return [`@@ -1,${total - added.length} +1,${total} @@`, ...body].join("\n")
}

/** A tiny in-memory GitHub: records requests and serves the PR's files and existing comments. */
function fakeGitHub(opts: { patch?: string; issueComments?: Array<{ id: number; body: string }>; reviewComments?: Array<{ body: string }>; reviewStatus?: number } = {}) {
  const calls: Array<{ method: string; path: string; body?: any }> = []
  const respond = (status: number, data: unknown) => ({ ok: status < 300, status, json: async () => data, text: async () => JSON.stringify(data) })
  const fetchImpl = async (url: string, init: { method: string; body?: string }) => {
    const p = new URL(url).pathname
    calls.push({ method: init.method, path: p, body: init.body ? JSON.parse(init.body) : undefined })
    if (init.method === "GET" && p.endsWith("/issues/7/comments")) return respond(200, opts.issueComments ?? [])
    if (init.method === "GET" && p.endsWith("/pulls/7/files"))
      return respond(200, [{ filename: "app/page.tsx", patch: opts.patch ?? patchAdding(9, [4, 5, 6]) }])
    if (init.method === "GET" && p.endsWith("/pulls/7/comments")) return respond(200, opts.reviewComments ?? [])
    if (init.method === "POST" && p.endsWith("/reviews")) return respond(opts.reviewStatus ?? 200, opts.reviewStatus ? { message: "Unprocessable" } : {})
    return respond(200, {})
  }
  const client = new GitHubClient({ apiUrl: "https://api.github.test", token: "t", owner: "o", repo: "r" }, fetchImpl)
  return { client, calls }
}

const log = () => {}

describe("diff helpers", () => {
  it("reads new-side ranges from hunk headers", () => {
    const ranges = newSideRanges("@@ -1,3 +1,4 @@\n a\n+b\n@@ -20 +21 @@\n-x\n+y\n@@ -30,2 +32,0 @@\n-gone")
    expect(ranges).toEqual([{ start: 1, end: 4 }, { start: 21, end: 21 }])
    expect(hunkContaining(ranges, 2, 4)).toEqual({ start: 1, end: 4 })
    expect(hunkContaining(ranges, 4, 21)).toBeUndefined()
    expect(lineInDiff(ranges, 21)).toBe(true)
    expect(lineInDiff(ranges, 10)).toBe(false)
  })

  it("tracks which new-side lines were added, not just which are in a hunk", () => {
    const patch = [
      "@@ -14,6 +14,9 @@", " ctx", " ctx", " ctx", "+add", "+add", "+add", " ", " ctx", " ctx",
      "@@ -71,7 +74,7 @@", " ctx", " ctx", " ctx", "-old", "+new", " ctx", " ctx", " ctx",
    ].join("\n")
    expect([...addedLines(patch)]).toEqual([17, 18, 19, 77])
  })
})

describe("suggestionLines", () => {
  it("rebuilds whole lines when the element shares a line with other code", () => {
    const text = 'const a = <button className="x">Go</button> // keep\n'
    const start = text.indexOf("<button")
    const f = finding({ line: 1, endLine: 1, fix: fix({ replacement: "<Button>Go</Button>", span: { start, end: text.indexOf(" // keep") } }) })
    expect(suggestionLines(text, f)).toBe("const a = <Button>Go</Button> // keep")
  })
})

describe("inlineBody", () => {
  it("embeds a suggestion block and a stable hidden key", () => {
    const f = finding()
    const body = inlineBody("app/page.tsx", f, { kind: "suggestion", lines: "      <Button />" })
    expect(body).toContain("```suggestion\n      <Button />\n```")
    expect(body).toContain(`<!-- doppel:finding:${findingKey("app/page.tsx", f)} -->`)
    expect(findingKey("app/page.tsx", f)).toBe(findingKey("app/page.tsx", finding({ line: 40, endLine: 42 })))
  })
})

describe("postToPullRequest", () => {
  it("creates the summary and posts a one-click suggestion for a verified fix needing no import", async () => {
    const { report, root } = repoWith([finding()])
    const { client, calls } = fakeGitHub()
    const result = await postToPullRequest({ client, report, repoRoot: root, prNumber: 7, headSha: "abc", inline: true, log })

    expect(result).toEqual({ summary: "created", inline: { posted: 1, suggestions: 1, alreadyPosted: 0, untouched: 0 } })
    const summary = calls.find((c) => c.method === "POST" && c.path.endsWith("/issues/7/comments"))!
    expect(summary.body.body).toContain(SUMMARY_MARKER)
    const review = calls.find((c) => c.path.endsWith("/reviews"))!
    expect(review.body.commit_id).toBe("abc")
    const comment = review.body.comments[0]
    expect(comment).toMatchObject({ path: "app/page.tsx", start_line: 4, line: 6, side: "RIGHT" })
    expect(comment.body).toContain("```suggestion\n      <Button onClick={save}>\n        Save\n      </Button>\n```")
  })

  it("shows a diff instead of a suggestion when the fix needs an import", async () => {
    const { report, root } = repoWith([finding({ fix: fix({ imports: ['import { Button } from "@/components/ui/button"'] }) })])
    const { client, calls } = fakeGitHub()
    const result = await postToPullRequest({ client, report, repoRoot: root, prNumber: 7, headSha: "abc", inline: true, log })
    expect(result.inline).toMatchObject({ posted: 1, suggestions: 0 })
    const comment = calls.find((c) => c.path.endsWith("/reviews"))!.body.comments[0]
    expect(comment.body).not.toContain("```suggestion")
    expect(comment.body).toContain("```diff")
    expect(comment.body).toContain("needs an import")
    expect(comment.line).toBe(4)
  })

  it("updates the existing summary comment instead of adding another", async () => {
    const { report, root } = repoWith([finding()])
    const { client, calls } = fakeGitHub({ issueComments: [{ id: 99, body: `old report\n${SUMMARY_MARKER}` }] })
    const result = await postToPullRequest({ client, report, repoRoot: root, prNumber: 7, headSha: "abc", inline: false, log })
    expect(result.summary).toBe("updated")
    expect(calls.some((c) => c.method === "PATCH" && c.path.endsWith("/issues/comments/99"))).toBe(true)
    expect(calls.some((c) => c.method === "POST" && c.path.endsWith("/issues/7/comments"))).toBe(false)
  })

  it("does not repost a finding that already has a comment", async () => {
    const f = finding()
    const { report, root } = repoWith([f])
    const { client, calls } = fakeGitHub({ reviewComments: [{ body: `earlier\n<!-- doppel:finding:${findingKey("app/page.tsx", f)} -->` }] })
    const result = await postToPullRequest({ client, report, repoRoot: root, prNumber: 7, headSha: "abc", inline: true, log })
    expect(result.inline).toMatchObject({ posted: 0, alreadyPosted: 1 })
    expect(calls.some((c) => c.path.endsWith("/reviews"))).toBe(false)
  })

  it("skips findings whose lines aren't in the diff", async () => {
    const { report, root } = repoWith([finding()])
    const { client, calls } = fakeGitHub({ patch: "@@ -8,2 +8,2 @@\n-a\n+b" })
    const result = await postToPullRequest({ client, report, repoRoot: root, prNumber: 7, headSha: "abc", inline: true, log })
    expect(result.inline).toMatchObject({ posted: 0, untouched: 1 })
    expect(calls.some((c) => c.path.endsWith("/reviews"))).toBe(false)
  })

  it("leaves old drift that only appears in a hunk's context lines to the summary", async () => {
    const { report, root } = repoWith([finding()])
    const { client, calls } = fakeGitHub({ patch: patchAdding(9, [8]) })
    const result = await postToPullRequest({ client, report, repoRoot: root, prNumber: 7, headSha: "abc", inline: true, log })
    expect(result.inline).toMatchObject({ posted: 0, untouched: 1 })
    expect(calls.some((c) => c.path.endsWith("/reviews"))).toBe(false)
  })

  it("comments on drift the change touched even when the element starts before the hunk", async () => {
    // Only line 5 (the button's label) changed and the hunk starts there, after the element's
    // first line: no suggestion fits, but a comment anchored on line 5 does.
    const { report, root } = repoWith([finding()])
    const { client, calls } = fakeGitHub({ patch: ["@@ -5,2 +5,2 @@", "-        Old", "+        Save", "       </button>"].join("\n") })
    const result = await postToPullRequest({ client, report, repoRoot: root, prNumber: 7, headSha: "abc", inline: true, log })
    expect(result.inline).toMatchObject({ posted: 1, suggestions: 0 })
    const comment = calls.find((c) => c.path.endsWith("/reviews"))!.body.comments[0]
    expect(comment.line).toBe(5)
    expect(comment.start_line).toBeUndefined()
    expect(comment.body).toContain("```diff")
  })

  it("keeps going when GitHub rejects the line positions", async () => {
    const { report, root } = repoWith([finding()])
    const messages: string[] = []
    const { client } = fakeGitHub({ reviewStatus: 422 })
    const result = await postToPullRequest({ client, report, repoRoot: root, prNumber: 7, headSha: "abc", inline: true, log: (m) => messages.push(m) })
    expect(result).toMatchObject({ summary: "created", inline: { posted: 0, suggestions: 0 } })
    expect(messages.join("\n")).toMatch(/head commit/)
  })
})
