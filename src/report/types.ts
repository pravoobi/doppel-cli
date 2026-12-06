import type { Adjudication } from "../agent/schemas.js"
import type { TierModels } from "../llm/models.js"
import type { CostSummary } from "../llm/router.js"

/**
 * - drift / intentional / not-drift: the adjudicator's classification
 * - triaged-out: the cheap pass found no plausible match, so no adjudication was spent on it
 * - candidate: deterministic (--no-llm) mode; structurally matches but was never judged by a model
 * - ignored: a `doppel-ignore` comment sits directly above it
 * - error: a model call failed for this candidate; the rest of the run continued
 */
export type FindingStatus = "drift" | "intentional" | "not-drift" | "triaged-out" | "candidate" | "ignored" | "error"

export type Finding = {
  id: string
  status: FindingStatus
  /** Relative to the scan root, forward slashes. */
  file: string
  line: number
  endLine: number
  rootTag: string
  shortlist: string[]
  /** Best-matching design-system component, when one was identified. */
  component: string | null
  importPath: string | null
  triage: { confidence: number; reason: string } | null
  adjudication: Adjudication | null
  source: string
  /** Set when this finding copies the verdict of identical markup in the same file ("file:line"). */
  sameAs?: string
  /** A suggested replacement, present with --suggest or --fix on drift findings. */
  fix?: Fix
  error?: string
}

/**
 * - verified: applied in place, the file type-checks with no new errors
 * - partial: no new errors, but React's types weren't installed, so props went unchecked
 * - failed: still introduces type errors after one repair attempt; never written to disk
 * - error: no usable replacement (the model call failed or returned nothing applicable)
 */
export type FixStatus = "verified" | "partial" | "failed" | "error"

export type Fix = {
  status: FixStatus
  /** The replacement JSX as it would be inserted (re-indented to fit). */
  replacement: string
  /** Import statements added or extended, as they would read. */
  imports: string[]
  /** Unified diff of this fix alone against the original file. */
  diff: string
  notes: string
  confidence: number
  /** True when the first attempt failed verification and a repair was tried. */
  repaired: boolean
  /** New type errors (failed) or what went wrong (error). */
  errors: string[]
  /** Set by --fix: whether this fix was written to disk. */
  written?: boolean
  /** Set by --fix when a verified fix was not written, and why. */
  notWritten?: string
  /** Character span of the original element, for applying the fix. */
  span: { start: number; end: number }
}

export type ReportStats = {
  filesScanned: number
  componentsIndexed: number
  rawCandidates: number
  shortlisted: number
  filteredBeforeInference: number
  ignored: number
  triagedOut: number
  adjudicated: number
  drift: number
  intentional: number
  notDrift: number
  errors: number
  /** Present when fixes were requested. */
  fixes?: { verified: number; partial: number; failed: number; error: number; written: number }
}

export type Report = {
  tool: { name: "doppel"; version: string }
  generatedAt: string
  root: string
  ds: string
  mode: "llm" | "deterministic"
  since?: string
  models?: TierModels
  stats: ReportStats
  findings: Finding[]
  cost?: CostSummary
}
