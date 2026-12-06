import { MockLanguageModelV4 } from "ai/test"

type Reply = string | ((prompt: string) => string)

function promptText(options: unknown): string {
  const prompt = (options as { prompt?: Array<{ role: string; content: unknown }> }).prompt ?? []
  return prompt
    .flatMap((m) => (typeof m.content === "string" ? [m.content] : (m.content as Array<{ text?: string }>).map((p) => p.text ?? "")))
    .join("\n")
}

/** Cheap tier: answers describe prompts, and triages every candidate as its first shortlisted component. */
export function cheapReply(prompt: string): string {
  if (prompt.includes("documenting a design-system component")) {
    return JSON.stringify({ description: "A component.", aliases: ["thing"] })
  }
  const json = prompt.split(/excerpt, truncated\):\r?\n/)[1].split(/\r?\n\r?\nFor EACH/)[0]
  const candidates = JSON.parse(json) as Array<{ id: string; shortlist: string[] }>
  return JSON.stringify({
    results: candidates.map((c) => ({ id: c.id, match: c.shortlist[0], confidence: 0.9, reason: "looks alike" })),
  })
}

/** Mid tier: every candidate is drift. */
export const driftReply = JSON.stringify({
  classification: "DRIFT",
  rationale: "Hand-rolled copy of the component.",
  propMapping: [{ from: "bg-red-50", to: "variant='destructive'", note: null }],
  unmappable: [],
  risk: "low",
})

/** A mock model that answers each call with the next reply (the last one repeats). */
export function mockModel(replies: Reply[], tokens = { input: 100, output: 50 }) {
  let i = 0
  const prompts: string[] = []
  const model = new MockLanguageModelV4({
    doGenerate: async (options) => {
      const text = promptText(options)
      prompts.push(text)
      const reply = replies[Math.min(i++, replies.length - 1)]
      return {
        content: [{ type: "text", text: typeof reply === "function" ? reply(text) : reply }],
        finishReason: { unified: "stop", raw: undefined },
        usage: {
          inputTokens: { total: tokens.input, noCache: tokens.input, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: tokens.output, text: tokens.output, reasoning: undefined },
        },
        warnings: [],
      }
    },
  })
  return { model, prompts }
}
