import { describe, expect, it } from "vitest"
import { shortlistFingerprint } from "../src/scanner/shortlist.js"
import type { Fingerprint } from "../src/types.js"

function fp(overrides: Partial<Fingerprint>): Fingerprint {
  return {
    rootTag: "button",
    depth: 0,
    childTags: [],
    classTokens: ["h-9", "rounded-md", "px-3"],
    ariaRole: null,
    hasHandler: true,
    textSample: "",
    file: "/repo/x.tsx",
    line: 1,
    ...overrides,
  }
}

describe("Button rule", () => {
  it("shortlists a plain <button> and a role=button div", () => {
    expect(shortlistFingerprint(fp({}))).toContain("Button")
    expect(shortlistFingerprint(fp({ rootTag: "div", ariaRole: "button" }))).toContain("Button")
  })

  it("does not shortlist buttons that are really tabs, radios or menu items", () => {
    for (const role of ["tab", "radio", "menuitem", "option", "switch"]) {
      expect(shortlistFingerprint(fp({ ariaRole: role }))).not.toContain("Button")
    }
  })
})
