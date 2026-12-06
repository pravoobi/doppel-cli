import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { Llm } from "../src/llm/router.js"
import { runDoppel } from "../src/pipeline.js"
import { cheapReply, driftReply, mockModel } from "./helpers.js"

const PAGE = [
  "export function Page() {",
  '  const label = "Save"',
  "  const save = () => {}",
  "  return (",
  "    <div>",
  '      <button className="rounded px-3 py-2 bg-blue-600 text-white" onClick={save}>{label}</button>',
  "    </div>",
  "  )",
  "}",
  "",
].join("\n")

/** A repo with stub React types, a typed Button, and one hand-rolled button using local variables. */
function makeRepo(): { root: string; page: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "doppel-fix-"))
  const write = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
    fs.writeFileSync(path.join(root, rel), body)
  }
  write("tsconfig.json", JSON.stringify({ compilerOptions: { jsx: "preserve", strict: true, skipLibCheck: true, baseUrl: ".", paths: { "@/*": ["./*"] } } }))
  write("node_modules/@types/react/package.json", JSON.stringify({ name: "@types/react", version: "0.0.0", types: "index.d.ts" }))
  write(
    "node_modules/@types/react/index.d.ts",
    "declare global { namespace JSX { interface Element {} interface IntrinsicElements { [name: string]: any } interface ElementChildrenAttribute { children: {} } } }\nexport {}\n"
  )
  write(
    "components/ui/button.tsx",
    'export function Button(props: { variant?: "default" | "outline"; onClick?: () => void; children?: unknown }) {\n  return <button onClick={props.onClick}>{props.children as never}</button>\n}\n'
  )
  write("app/page.tsx", PAGE)
  return { root, page: path.join(root, "app/page.tsx") }
}

const good = JSON.stringify({ replacementJsx: "<Button onClick={save}>{label}</Button>", notes: "Uses the default variant.", confidence: 0.9 })
const badProp = JSON.stringify({ replacementJsx: "<Button variant='primary' onClick={save}>{label}</Button>", notes: "", confidence: 0.5 })

function llmWith(strongReplies: string[]) {
  const strong = mockModel(strongReplies)
  const llm = new Llm(
    { cheap: "test:cheap", mid: "test:mid", strong: "test:strong" },
    {},
    { cheap: mockModel([cheapReply]).model, mid: mockModel([driftReply]).model, strong: strong.model }
  )
  return { llm, strong }
}

describe("fixes", () => {
  it("--suggest verifies a fix in place and leaves the file alone", async () => {
    const { root, page } = makeRepo()
    const { llm } = llmWith([good])
    const report = await runDoppel({ root, llm, fixes: "suggest" })
    const fix = report.findings.find((f) => f.status === "drift")?.fix
    expect(fix?.status).toBe("verified")
    expect(fix?.diff).toContain('+import { Button } from "@/components/ui/button"')
    expect(fix?.diff).toContain("+      <Button onClick={save}>{label}</Button>")
    expect(report.stats.fixes).toMatchObject({ verified: 1, written: 0 })
    expect(fs.readFileSync(page, "utf8")).toBe(PAGE)
  })

  it("--fix writes verified fixes to the file", async () => {
    const { root, page } = makeRepo()
    const { llm } = llmWith([good])
    const report = await runDoppel({ root, llm, fixes: "write" })
    const after = fs.readFileSync(page, "utf8")
    expect(after).toContain('import { Button } from "@/components/ui/button"')
    expect(after).toContain("<Button onClick={save}>{label}</Button>")
    expect(after).not.toContain("<button")
    expect(report.stats.fixes?.written).toBe(1)
    expect(report.findings.find((f) => f.fix)?.fix?.written).toBe(true)
  })

  it("repairs once when the first attempt fails the type-check", async () => {
    const { root } = makeRepo()
    const { llm, strong } = llmWith([badProp, good])
    const report = await runDoppel({ root, llm, fixes: "suggest" })
    const fix = report.findings.find((f) => f.fix)?.fix
    expect(fix).toMatchObject({ status: "verified", repaired: true })
    expect(strong.prompts).toHaveLength(2)
    expect(strong.prompts[1]).toMatch(/primary/)
  })

  it("never writes a fix that still fails after the repair", async () => {
    const { root, page } = makeRepo()
    const { llm, strong } = llmWith([badProp])
    const report = await runDoppel({ root, llm, fixes: "write" })
    const fix = report.findings.find((f) => f.fix)?.fix
    expect(fix?.status).toBe("failed")
    expect(fix?.errors.join("\n")).toMatch(/primary/)
    expect(strong.prompts).toHaveLength(2)
    expect(fs.readFileSync(page, "utf8")).toBe(PAGE)
  })

  it("tells the model about nested drift and writes only the outer fix", async () => {
    const { root, page } = makeRepo()
    const nestedPage = PAGE.replace(
      "    <div>\n",
      '    <div>\n      <section className="rounded-lg border p-6">\n        <button className="rounded px-3 py-2 bg-pink-600" onClick={save}>Go</button>\n      </section>\n'
    )
    fs.writeFileSync(page, nestedPage)
    fs.writeFileSync(
      path.join(root, "components/ui/card.tsx"),
      "export function Card(props: { children?: unknown }) {\n  return <div>{props.children as never}</div>\n}\n"
    )
    // Key on the element being replaced: every prompt includes the whole file as context.
    const target = (prompt: string) => prompt.split("nothing around it):\n```tsx\n")[1] ?? ""
    const strong = mockModel([
      (prompt) =>
        target(prompt).startsWith("<section")
          ? JSON.stringify({ replacementJsx: "<Card><Button onClick={save}>Go</Button></Card>", notes: "", confidence: 0.9 })
          : target(prompt).includes("bg-pink-600")
            ? JSON.stringify({ replacementJsx: "<Button onClick={save}>Go</Button>", notes: "", confidence: 0.9 })
            : JSON.stringify({ replacementJsx: "<Button onClick={save}>{label}</Button>", notes: "", confidence: 0.9 }),
    ])
    const llm = new Llm(
      { cheap: "test:cheap", mid: "test:mid", strong: "test:strong" },
      {},
      { cheap: mockModel([cheapReply]).model, mid: mockModel([driftReply]).model, strong: strong.model }
    )
    const report = await runDoppel({ root, llm, fixes: "write" })

    const outerPrompt = strong.prompts.find((p) => target(p).startsWith("<section"))!
    expect(outerPrompt).toMatch(/should become Button:[\s\S]*bg-pink-600/)
    // The outer <section>'s source contains the inner button too, so match on the root tag.
    const inner = report.findings.find((f) => f.source.startsWith("<button") && f.source.includes("bg-pink-600"))!
    expect(inner.fix?.notWritten).toMatch(/inside the fix for app\/page\.tsx:/)
    const after = fs.readFileSync(page, "utf8")
    expect(after).toContain("<Card><Button onClick={save}>Go</Button></Card>")
    expect(after).toMatch(/import \{ Button \} from "@\/components\/ui\/button"/)
    expect(after).toMatch(/import \{ Card \} from "@\/components\/ui\/card"/)
  })

  it("makes no strong-tier calls without --suggest or --fix", async () => {
    const { root } = makeRepo()
    const { llm, strong } = llmWith([good])
    const report = await runDoppel({ root, llm })
    expect(strong.prompts).toHaveLength(0)
    expect(report.stats.fixes).toBeUndefined()
  })
})
