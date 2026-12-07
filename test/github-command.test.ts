import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { GitHubClient } from "../src/github/client.js"
import { githubComment } from "../src/github/command.js"
import type { Report } from "../src/report/types.js"

function setup(event: unknown) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doppel-ghc-"))
  const report: Report = {
    tool: { name: "doppel", version: "0.0.0-test" },
    generatedAt: "2026-01-01T00:00:00.000Z",
    root: dir,
    ds: "components/ui",
    mode: "llm",
    stats: { filesScanned: 1, componentsIndexed: 1, rawCandidates: 0, shortlisted: 0, filteredBeforeInference: 0, ignored: 0, triagedOut: 0, adjudicated: 0, drift: 0, intentional: 0, notDrift: 0, errors: 0 },
    findings: [],
  }
  const reportPath = path.join(dir, "doppel-report.json")
  fs.writeFileSync(reportPath, JSON.stringify(report))
  const eventPath = path.join(dir, "event.json")
  fs.writeFileSync(eventPath, JSON.stringify(event))
  const summaryPath = path.join(dir, "summary.md")
  const env = { GITHUB_STEP_SUMMARY: summaryPath, GITHUB_EVENT_PATH: eventPath, GITHUB_REPOSITORY: "o/r", GITHUB_TOKEN: "t" }
  return { reportPath, summaryPath, env }
}

function clientReturning(status: number) {
  const fetchImpl = async () => ({ ok: status < 300, status, json: async () => [], text: async () => JSON.stringify({ message: "Resource not accessible by integration" }) })
  return new GitHubClient({ apiUrl: "https://api.github.test", token: "t", owner: "o", repo: "r" }, fetchImpl)
}

describe("github-comment", () => {
  it("writes the job summary and skips PR comments outside a pull request", async () => {
    const { reportPath, summaryPath, env } = setup({ ref: "refs/heads/main" })
    const logs: string[] = []
    await githubComment(reportPath, { inline: true, env, log: (m) => logs.push(m), client: clientReturning(200) })
    expect(fs.readFileSync(summaryPath, "utf8")).toContain("design-system drift report")
    expect(logs.join("\n")).toMatch(/Not a pull request event/)
  })

  it("treats a read-only token (fork PRs) as a warning, not a failure", async () => {
    const { reportPath, env } = setup({ pull_request: { number: 7, head: { sha: "abc" } } })
    const logs: string[] = []
    await expect(
      githubComment(reportPath, { inline: true, env, log: (m) => logs.push(m), client: clientReturning(403) })
    ).resolves.toBeUndefined()
    expect(logs.join("\n")).toMatch(/expected on PRs from forks/)
  })

  it("fails clearly without a token", async () => {
    const { reportPath, env } = setup({ pull_request: { number: 7, head: { sha: "abc" } } })
    await expect(githubComment(reportPath, { inline: true, env: { ...env, GITHUB_TOKEN: "" }, log: () => {} })).rejects.toThrow(/GITHUB_TOKEN/)
  })
})
