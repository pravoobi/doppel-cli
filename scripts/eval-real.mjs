#!/usr/bin/env node
/**
 * Scores doppel reports from the real repositories in eval/real-repos.json
 * against the author's hand labels.
 *
 *   git clone https://github.com/shadcn-ui/taxonomy && git -C taxonomy checkout <commit>
 *   node dist/cli.js scan taxonomy --out reports/taxonomy
 *   node scripts/eval-real.mjs reports      # expects reports/<repo-name>/doppel-report.json
 *
 * Precision counts debatable (D) calls as wrong in "strict" and leaves them out
 * in "excluding debatable". A real drift (T) that wasn't called drift is a miss.
 */

import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const reportsDir = process.argv[2] ?? "reports"
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const { repos } = JSON.parse(fs.readFileSync(path.join(root, "eval/real-repos.json"), "utf8"))

let t = 0
let d = 0
let f = 0
let missed = 0
for (const repo of repos) {
  const file = path.resolve(reportsDir, repo.name, "doppel-report.json")
  if (!fs.existsSync(file)) {
    console.log(`skip  ${repo.name} (no report at ${file})`)
    continue
  }
  const report = JSON.parse(fs.readFileSync(file, "utf8"))
  for (const [loc, label] of Object.entries(repo.labels)) {
    const i = loc.lastIndexOf(":")
    const finding = report.findings.find((x) => x.file === loc.slice(0, i) && x.line === Number(loc.slice(i + 1)))
    const calledDrift = finding?.status === "drift"
    if (calledDrift && label === "T") t++
    else if (calledDrift && label === "D") d++
    else if (calledDrift) {
      f++
      console.log(`false ${repo.name} ${loc}`)
    } else if (label === "T") {
      missed++
      console.log(`miss  ${repo.name} ${loc} (${finding?.status ?? "not shortlisted"})`)
    }
  }
}

const calls = t + d + f
const pct = (n, m) => (m === 0 ? "n/a" : `${Math.round((100 * n) / m)}%`)
console.log(
  `\n${calls} drift calls: ${t} real, ${d} debatable, ${f} wrong. ` +
    `Precision ${pct(t, calls)} strict, ${pct(t, t + f)} excluding debatable. ${missed} real drift missed.`
)
