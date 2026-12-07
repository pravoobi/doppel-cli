/**
 * action.yml only runs on someone's pull request, so a typo there surfaces in the worst place.
 * Parse it and syntax-check every embedded bash script here instead.
 */

import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import YAML from "yaml"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const action = YAML.parse(fs.readFileSync(path.resolve(__dirname, "../action.yml"), "utf8")) as {
  inputs: Record<string, { default?: string }>
  runs: { using: string; steps: Array<{ name: string; run?: string; shell?: string; uses?: string }> }
}
const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../package.json"), "utf8")) as { version: string }

describe("action.yml", () => {
  it("is a composite action whose run steps all use bash", () => {
    expect(action.runs.using).toBe("composite")
    for (const step of action.runs.steps.filter((s) => s.run)) expect(step.shell, step.name).toBe("bash")
  })

  it("defaults to the package's own version", () => {
    expect(action.inputs.version.default).toBe(pkg.version)
  })

  it("has valid bash in every run step", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doppel-action-"))
    for (const step of action.runs.steps.filter((s) => s.run)) {
      // Actions renders ${{ }} expressions before bash ever sees the script.
      const file = path.join(dir, "step.sh")
      fs.writeFileSync(file, step.run!.replace(/\$\{\{[^}]*\}\}/g, "X"))
      expect(() => execFileSync("bash", ["-n", file], { stdio: "pipe" }), step.name).not.toThrow()
    }
  })
})
