import { describe, expect, it } from "vitest"
import { applyPatch, applyPatches, jsxTagNames, matchQuoteStyle, reindent, unifiedDiff } from "../src/fix/patch.js"
import type { DsComponent } from "../src/types.js"

function ds(name: string, importPath: string): DsComponent {
  return { name, importPath, props: [], variants: {}, sourceExcerpt: "", description: "", aliases: [] }
}
const components = [
  ds("Button", "@/components/ui/button"),
  ds("Card", "@/components/ui/card"),
  ds("CardHeader", "@/components/ui/card"),
  ds("CardTitle", "@/components/ui/card"),
]

function spanOf(text: string, snippet: string) {
  const start = text.indexOf(snippet)
  return { start, end: start + snippet.length }
}

describe("reindent", () => {
  it("keeps relative nesting under the destination indent", () => {
    expect(reindent("<Card>\n    <CardTitle>Hi</CardTitle>\n  </Card>", "      ")).toBe(
      "<Card>\n        <CardTitle>Hi</CardTitle>\n      </Card>"
    )
  })
})

describe("jsxTagNames", () => {
  it("collects component tags and reports syntax errors", () => {
    expect(jsxTagNames("<Card><Card.Header /><div /><Button>x</Button></Card>").tags.sort()).toEqual(["Button", "Card"])
    expect(jsxTagNames("<Card><CardTitle>").syntaxErrors.length).toBeGreaterThan(0)
  })
})

describe("applyPatch", () => {
  it("replaces only the element's span, even when it shares a line", () => {
    const original = `export function A() {\n  return <button className="x">Save</button>\n}\n`
    const result = applyPatch(original, spanOf(original, `<button className="x">Save</button>`), "<Button>Save</Button>", components)
    expect(result.text).toContain("  return <Button>Save</Button>\n")
  })

  it("adds the import for a new component, after existing imports", () => {
    const original = `import { useState } from "react"\n\nexport function A() {\n  return <button>Save</button>\n}\n`
    const result = applyPatch(original, spanOf(original, "<button>Save</button>"), "<Button>Save</Button>", components)
    expect(result.imports).toEqual([`import { Button } from "@/components/ui/button"`])
    expect(result.text.indexOf("useState")).toBeLessThan(result.text.indexOf("@/components/ui/button"))
  })

  it("follows the file's semicolon style for new imports", () => {
    const original = `import { useState } from "react";\n\nexport function A() {\n  return <button>Save</button>;\n}\n`
    const result = applyPatch(original, spanOf(original, "<button>Save</button>"), "<Button>Save</Button>", components)
    expect(result.imports).toEqual([`import { Button } from "@/components/ui/button";`])
  })

  it("extends an existing import from the same module instead of duplicating it", () => {
    const original = `import { Card } from '@/components/ui/card'\n\nexport function A() {\n  return <Card><h3>T</h3></Card>\n}\n`
    const result = applyPatch(original, spanOf(original, "<h3>T</h3>"), "<CardHeader><CardTitle>T</CardTitle></CardHeader>", components)
    expect(result.text).toMatch(/import \{ Card, CardHeader, CardTitle \} from '@\/components\/ui\/card'/)
    expect(result.text.match(/@\/components\/ui\/card/g)).toHaveLength(1)
  })

  it("reports a module that gains several names as one final import line", () => {
    const original = `export function A() {\n  return <section>T</section>\n}\n`
    const result = applyPatch(original, spanOf(original, "<section>T</section>"), "<Card><CardHeader><CardTitle>T</CardTitle></CardHeader></Card>", components)
    expect(result.imports).toEqual([`import { Card, CardHeader, CardTitle } from "@/components/ui/card"`])
  })

  it("does not re-import a component the file already has", () => {
    const original = `import { Button } from "@/components/ui/button"\nexport function A() {\n  return <a>Go</a>\n}\n`
    const result = applyPatch(original, spanOf(original, "<a>Go</a>"), "<Button>Go</Button>", components)
    expect(result.imports).toEqual([])
  })

  it("keeps 'use client' first when the file has no imports", () => {
    const original = `"use client"\n\nexport function A() {\n  return <button>Save</button>\n}\n`
    const result = applyPatch(original, spanOf(original, "<button>Save</button>"), "<Button>Save</Button>", components)
    expect(result.text.trimStart().startsWith(`"use client"`)).toBe(true)
    expect(result.text).toContain(`import { Button } from "@/components/ui/button"`)
  })

  it("removes an import the fix made unused, and only that one", () => {
    const original = [
      `import { buttonVariants } from "@/components/ui/button"`,
      `import { cn } from "@/lib/utils"`,
      `import { neverUsed } from "@/lib/other"`,
      ``,
      `export function A() {`,
      `  return <button className={cn(buttonVariants())}>Save</button>`,
      `}`,
      ``,
    ].join("\n")
    const result = applyPatch(original, spanOf(original, `<button className={cn(buttonVariants())}>Save</button>`), "<Button>Save</Button>", components)
    expect(result.text).not.toContain("buttonVariants")
    expect(result.text).not.toContain("@/lib/utils")
    expect(result.text).toContain(`import { neverUsed } from "@/lib/other"`)
    expect(result.text).toContain(`import { Button } from "@/components/ui/button"`)
  })

  it("keeps an import the rest of the file still uses", () => {
    const original = `import { cn } from "@/lib/utils"\nconst x = cn("a")\nconst a = <button className={cn("p-2")}>Save</button>\n`
    const result = applyPatch(original, spanOf(original, `<button className={cn("p-2")}>Save</button>`), "<Button>Save</Button>", components)
    expect(result.text).toContain(`import { cn } from "@/lib/utils"`)
  })

  it("reports tags nobody provides instead of inventing imports", () => {
    const original = `export function A() {\n  return <button>Save</button>\n}\n`
    const result = applyPatch(original, spanOf(original, "<button>Save</button>"), "<Tooltip><Button>Save</Button></Tooltip>", components)
    expect(result.unresolvedTags).toEqual(["Tooltip"])
  })
})

describe("quote style", () => {
  it("puts single-quoted literals back into a double-quoted file", () => {
    expect(matchQuoteStyle(`<svg viewBox='0 0 24 24' onClick={() => log('saved')}><path d='M3 6h18' /></svg>`, '"')).toBe(
      `<svg viewBox="0 0 24 24" onClick={() => log("saved")}><path d="M3 6h18" /></svg>`
    )
  })

  it("leaves values that contain the target quote alone", () => {
    expect(matchQuoteStyle(`<p title='say "hi"'>x</p>`, '"')).toBe(`<p title='say "hi"'>x</p>`)
  })

  it("follows the file: a single-quoted file keeps single quotes", () => {
    const original = `import { x } from 'y'\nconst a = <button className='p-2'>Save</button>\n`
    const result = applyPatch(original, spanOf(original, `<button className='p-2'>Save</button>`), `<Button size='sm'>Save</Button>`, components)
    expect(result.replacement).toBe(`<Button size='sm'>Save</Button>`)
  })

  it("normalises a fix inserted into a double-quoted file", () => {
    const original = `import { x } from "y"\nconst a = <button className="p-2">Save</button>\n`
    const result = applyPatch(original, spanOf(original, `<button className="p-2">Save</button>`), `<Button size='sm'>Save</Button>`, components)
    expect(result.replacement).toBe(`<Button size="sm">Save</Button>`)
  })
})

describe("applyPatches", () => {
  it("applies several edits to one file with the imports added once", () => {
    const original = `export function A() {\n  return (\n    <div>\n      <button>One</button>\n      <section className="rounded border p-4">Two</section>\n    </div>\n  )\n}\n`
    const result = applyPatches(
      original,
      [
        { span: spanOf(original, "<button>One</button>"), replacementJsx: "<Button>One</Button>" },
        { span: spanOf(original, `<section className="rounded border p-4">Two</section>`), replacementJsx: "<Card>Two</Card>" },
      ],
      components
    )
    expect(result.text).toContain("<Button>One</Button>")
    expect(result.text).toContain("<Card>Two</Card>")
    expect(result.imports).toHaveLength(2)
  })

  it("refuses overlapping edits", () => {
    const original = `const a = <div><span>x</span></div>\n`
    expect(() =>
      applyPatches(
        original,
        [
          { span: spanOf(original, "<div><span>x</span></div>"), replacementJsx: "<Card />" },
          { span: spanOf(original, "<span>x</span>"), replacementJsx: "<Button />" },
        ],
        components
      )
    ).toThrow(/overlapping/)
  })
})

describe("unifiedDiff", () => {
  it("produces a git-style diff", () => {
    const diff = unifiedDiff("app/page.tsx", "a\nb\n", "a\nc\n")
    expect(diff.startsWith("--- a/app/page.tsx\n+++ b/app/page.tsx\n")).toBe(true)
    expect(diff).toContain("-b\n+c")
  })
})
