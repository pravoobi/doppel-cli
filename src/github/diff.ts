/**
 * GitHub only accepts review comments on lines that appear in the pull request's diff, and a
 * multi-line comment (and so a suggestion) has to sit inside a single hunk. These helpers read the
 * `patch` GitHub returns for each file and answer "can a comment go on lines a-b?".
 */

export type LineRange = { start: number; end: number }

/** New-side line ranges covered by each hunk of a unified diff patch. */
export function newSideRanges(patch: string): LineRange[] {
  const ranges: LineRange[] = []
  for (const m of patch.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(m[1])
    const count = m[2] === undefined ? 1 : Number(m[2])
    if (count > 0) ranges.push({ start, end: start + count - 1 })
  }
  return ranges
}

/** The hunk containing every line from `start` to `end`, if one does. */
export function hunkContaining(ranges: LineRange[], start: number, end: number): LineRange | undefined {
  return ranges.find((r) => r.start <= start && end <= r.end)
}

export function lineInDiff(ranges: LineRange[], line: number): boolean {
  return ranges.some((r) => r.start <= line && line <= r.end)
}

/**
 * New-side line numbers this change added or modified. A finding only deserves an inline comment
 * when the pull request touched one of its lines; drift that merely sits in a hunk's context lines
 * is old code, and stays in the summary.
 */
export function addedLines(patch: string): Set<number> {
  const added = new Set<number>()
  let line = 0
  for (const raw of patch.split("\n")) {
    const hunk = raw.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/)
    if (hunk) {
      line = Number(hunk[1])
      continue
    }
    if (line === 0 || raw.startsWith("\\")) continue
    if (raw.startsWith("+")) added.add(line++)
    else if (!raw.startsWith("-")) line++
  }
  return added
}
