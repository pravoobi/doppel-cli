/**
 * Strong tier, once per drift finding: write the replacement JSX, and if it
 * fails verification, repair it exactly once with the errors. Never looped
 * further; that's how fix costs run away.
 */

import type { Llm } from "../llm/router.js"
import type { DsComponent } from "../types.js"
import { loadPrompt } from "./prompts.js"
import { MigrationSchema, type Adjudication, type Migration } from "./schemas.js"

// Seen with Nemotron Ultra at temperature 0: occasional runaway repetition until the token limit.
const TEMPERATURE = 0.2
const MAX_OUTPUT_TOKENS = 8000

export type MigrateInput = {
  candidateSource: string
  surroundingSource: string
  component: DsComponent
  /** Every design-system component importable alongside it (e.g. Card, CardHeader, CardTitle). */
  related: DsComponent[]
  adjudication: Adjudication
  /** Drift findings inside this element, so one fix converts the whole subtree. */
  nested?: Array<{ source: string; component: string }>
}

function relatedList(input: { component: DsComponent; related: DsComponent[] }): string {
  const byModule = new Map<string, string[]>()
  for (const c of [input.component, ...input.related]) {
    const names = byModule.get(c.importPath) ?? []
    if (!names.includes(c.name)) names.push(c.name)
    byModule.set(c.importPath, names)
  }
  return [...byModule].map(([module, names]) => `- ${names.join(", ")} (from "${module}")`).join("\n")
}

function componentVars(component: DsComponent) {
  return {
    componentName: component.name,
    componentProps: JSON.stringify(component.props, null, 2),
    componentVariants: JSON.stringify(component.variants, null, 2),
  }
}

export function migrateCandidate(llm: Llm, input: MigrateInput): Promise<Migration> {
  return llm.generate({
    tier: "strong",
    stage: "migrate",
    prompt: loadPrompt("migrate", {
      ...componentVars(input.component),
      candidateSource: input.candidateSource,
      surroundingSource: input.surroundingSource,
      componentSourceExcerpt: input.component.sourceExcerpt,
      relatedComponents: relatedList(input),
      propMapping: JSON.stringify(input.adjudication.propMapping, null, 2),
      unmappable: input.adjudication.unmappable.length ? input.adjudication.unmappable.map((u) => `- ${u}`).join("\n") : "(none)",
      nestedDrift: input.nested?.length
        ? input.nested.map((n) => `- should become ${n.component}:\n\`\`\`tsx\n${n.source}\n\`\`\``).join("\n")
        : "(none)",
    }),
    schema: MigrationSchema,
    schemaName: "Migration",
    temperature: TEMPERATURE,
    maxOutputTokens: MAX_OUTPUT_TOKENS,
  })
}

export type RepairInput = Omit<MigrateInput, "adjudication" | "nested"> & { previous: Migration; errors: string[] }

export function repairMigration(llm: Llm, input: RepairInput): Promise<Migration> {
  return llm.generate({
    tier: "strong",
    stage: "repair",
    prompt: loadPrompt("repair", {
      ...componentVars(input.component),
      candidateSource: input.candidateSource,
      surroundingSource: input.surroundingSource,
      relatedComponents: relatedList(input),
      previousReplacementJsx: input.previous.replacementJsx,
      errors: input.errors.join("\n"),
    }),
    schema: MigrationSchema,
    schemaName: "Migration",
    temperature: TEMPERATURE,
    maxOutputTokens: MAX_OUTPUT_TOKENS,
  })
}
