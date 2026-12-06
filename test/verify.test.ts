import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { applyPatch } from "../src/fix/patch.js"
import { TypeChecker } from "../src/fix/verify.js"
import type { DsComponent } from "../src/types.js"

const button: DsComponent = {
  name: "Button",
  importPath: "@/components/ui/button",
  props: [],
  variants: {},
  sourceExcerpt: "",
  description: "",
  aliases: [],
}

/** A tiny repo with stub React types, so the type-checker can check JSX props for real. */
function makeRepo(page: string, withReactTypes = true): { root: string; file: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "doppel-verify-"))
  const write = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
    fs.writeFileSync(path.join(root, rel), body)
  }
  write(
    "tsconfig.json",
    JSON.stringify({ compilerOptions: { jsx: "preserve", strict: true, skipLibCheck: true, baseUrl: ".", paths: { "@/*": ["./*"] } } })
  )
  if (withReactTypes) {
    write("node_modules/@types/react/package.json", JSON.stringify({ name: "@types/react", version: "0.0.0", types: "index.d.ts" }))
    write(
      "node_modules/@types/react/index.d.ts",
      "declare global { namespace JSX { interface Element {} interface IntrinsicElements { [name: string]: any } interface ElementChildrenAttribute { children: {} } } }\nexport {}\n"
    )
  }
  write(
    "components/ui/button.tsx",
    'export function Button(props: { variant?: "default" | "outline"; onClick?: () => void; children?: unknown }) {\n  return <button onClick={props.onClick}>{props.children as never}</button>\n}\n'
  )
  write("app/page.tsx", page)
  return { root, file: path.join(root, "app/page.tsx") }
}

const PAGE = [
  "export function Page() {",
  '  const label = "Save"',
  "  return (",
  "    <div>",
  "      <button onClick={() => {}}>{label}</button>",
  "    </div>",
  "  )",
  "}",
  "",
].join("\n")
const TARGET = "<button onClick={() => {}}>{label}</button>"

function patch(page: string, replacement: string) {
  const start = page.indexOf(TARGET)
  return applyPatch(page, { start, end: start + TARGET.length }, replacement, [button]).text
}

describe("TypeChecker", () => {
  it("verifies a fix that uses a variable from its own component", () => {
    const { root, file } = makeRepo(PAGE)
    const result = new TypeChecker(root).check(file, patch(PAGE, "<Button onClick={() => {}}>{label}</Button>"))
    expect(result).toEqual({ status: "verified", newErrors: [] })
  })

  it("fails a fix that passes a prop value the component doesn't accept", () => {
    const { root, file } = makeRepo(PAGE)
    const result = new TypeChecker(root).check(file, patch(PAGE, "<Button variant='primary'>{label}</Button>"))
    expect(result.status).toBe("failed")
    expect(result.newErrors.join("\n")).toMatch(/primary/)
  })

  it("fails a fix whose component was never imported", () => {
    const { root, file } = makeRepo(PAGE)
    const start = PAGE.indexOf(TARGET)
    const noImport = PAGE.slice(0, start) + "<Button>{label}</Button>" + PAGE.slice(start + TARGET.length)
    const result = new TypeChecker(root).check(file, noImport)
    expect(result.status).toBe("failed")
    expect(result.newErrors.join("\n")).toMatch(/Button/)
  })

  it("ignores errors the file already had", () => {
    const broken = PAGE.replace('const label = "Save"', 'const label = "Save"\n  const count: number = "oops"')
    const { root, file } = makeRepo(broken)
    const result = new TypeChecker(root).check(file, patch(broken, "<Button onClick={() => {}}>{label}</Button>"))
    expect(result).toEqual({ status: "verified", newErrors: [] })
  })

  it("reports partial verification when React's types aren't installed", () => {
    const { root, file } = makeRepo(PAGE, false)
    const checker = new TypeChecker(root)
    expect(checker.depsInstalled).toBe(false)
    expect(checker.check(file, patch(PAGE, "<Button>{label}</Button>")).status).toBe("partial")
  })

  it("leaves the file's in-memory state untouched between checks", () => {
    const { root, file } = makeRepo(PAGE)
    const checker = new TypeChecker(root)
    checker.check(file, patch(PAGE, "<Button variant='primary'>{label}</Button>"))
    expect(checker.check(file, patch(PAGE, "<Button>{label}</Button>")).status).toBe("verified")
    expect(fs.readFileSync(file, "utf8")).toBe(PAGE)
  })
})
