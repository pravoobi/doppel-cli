/**
 * `doppel github-comment`: posts a report produced by `doppel scan` to the pull request that
 * triggered a GitHub Actions run. Reads the standard GITHUB_* environment and event payload.
 */

import { execFileSync } from "node:child_process"
import fs from "node:fs"
import { ConfigError } from "../errors.js"
import { toMarkdown } from "../report/markdown.js"
import type { Report } from "../report/types.js"
import { GitHubClient, GitHubError } from "./client.js"
import { postToPullRequest } from "./post.js"

const MAX_SUMMARY_BYTES = 900_000 // the job summary limit is 1 MiB

export type CommentEnv = NodeJS.ProcessEnv

type PullRequestEvent = { pull_request?: { number: number; head: { sha: string } } }

function gitTopLevel(dir: string): string | undefined {
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()
  } catch {
    return undefined
  }
}

export function writeJobSummary(report: Report, env: CommentEnv): boolean {
  const file = env.GITHUB_STEP_SUMMARY
  if (!file) return false
  let md = toMarkdown(report)
  if (Buffer.byteLength(md) > MAX_SUMMARY_BYTES) md = `${md.slice(0, MAX_SUMMARY_BYTES)}\n\n…truncated.\n`
  fs.appendFileSync(file, `${md}\n`)
  return true
}

export async function githubComment(
  reportPath: string,
  opts: { inline: boolean; env?: CommentEnv; log?: (m: string) => void; client?: GitHubClient }
): Promise<void> {
  const env = opts.env ?? process.env
  const log = opts.log ?? ((m: string) => console.error(m))
  if (!fs.existsSync(reportPath)) throw new ConfigError(`Report not found: ${reportPath}. Run doppel scan first.`)
  const report = JSON.parse(fs.readFileSync(reportPath, "utf8")) as Report

  if (writeJobSummary(report, env)) log("Wrote the report to the job summary")

  const event: PullRequestEvent = env.GITHUB_EVENT_PATH && fs.existsSync(env.GITHUB_EVENT_PATH)
    ? (JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, "utf8")) as PullRequestEvent)
    : {}
  const pr = event.pull_request
  if (!pr) {
    log("Not a pull request event; skipping PR comments.")
    return
  }
  const [owner, repo] = (env.GITHUB_REPOSITORY ?? "").split("/")
  if (!owner || !repo) throw new ConfigError("GITHUB_REPOSITORY is not set; github-comment is meant to run inside GitHub Actions.")
  if (!env.GITHUB_TOKEN) throw new ConfigError("GITHUB_TOKEN is not set. Pass it to the step, e.g. env: GITHUB_TOKEN: ${{ github.token }}.")

  const client =
    opts.client ??
    new GitHubClient({ apiUrl: env.GITHUB_API_URL ?? "https://api.github.com", token: env.GITHUB_TOKEN, owner, repo })
  try {
    const result = await postToPullRequest({
      client,
      report,
      repoRoot: gitTopLevel(report.root) ?? report.root,
      prNumber: pr.number,
      headSha: pr.head.sha,
      inline: opts.inline,
      log,
    })
    const i = result.inline
    log(
      `Summary comment ${result.summary}. Inline: ${i.posted} posted (${i.suggestions} one-click suggestions)` +
        `${i.alreadyPosted ? `, ${i.alreadyPosted} already on the PR` : ""}${i.untouched ? `, ${i.untouched} on lines this PR didn't change (summary only)` : ""}.`
    )
  } catch (err) {
    // Pull requests from forks get a read-only token: report, don't fail the build over it.
    if (err instanceof GitHubError && (err.status === 403 || err.status === 404)) {
      log(`Couldn't comment on the pull request (${err.message}). This is expected on PRs from forks; the report is in the job summary.`)
      return
    }
    throw err
  }
}
