import fs from "node:fs"

/**
 * The TypeScript parser drops a UTF-8 byte-order mark, so candidate offsets are
 * relative to the text without it. Read the same way, and remember the mark so a
 * write can put it back.
 */
export function readSource(file: string): { text: string; bom: boolean } {
  const raw = fs.readFileSync(file, "utf8")
  return raw.charCodeAt(0) === 0xfeff ? { text: raw.slice(1), bom: true } : { text: raw, bom: false }
}

export function writeSource(file: string, text: string, bom: boolean): void {
  fs.writeFileSync(file, bom ? `﻿${text}` : text)
}
