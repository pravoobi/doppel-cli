/** Minimal GitHub REST client on fetch. The API URL comes from the environment, so GitHub Enterprise works too. */

export class GitHubError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
    this.name = "GitHubError"
  }
}

export type GitHubTarget = { apiUrl: string; token: string; owner: string; repo: string }

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<{
  ok: boolean
  status: number
  json(): Promise<unknown>
  text(): Promise<string>
}>

export class GitHubClient {
  constructor(
    private readonly target: GitHubTarget,
    private readonly fetchImpl: FetchLike = fetch as unknown as FetchLike
  ) {}

  get repoPath(): string {
    return `/repos/${this.target.owner}/${this.target.repo}`
  }

  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Awaited<ReturnType<FetchLike>>
    try {
      res = await this.fetchImpl(`${this.target.apiUrl.replace(/\/$/, "")}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.target.token}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "doppel-cli",
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
    } catch (err) {
      const cause = (err as { cause?: { code?: string; message?: string } }).cause
      throw new GitHubError(0, `${method} ${path} failed: couldn't reach ${this.target.apiUrl} (${cause?.code ?? cause?.message ?? (err as Error).message})`)
    }
    if (!res.ok) {
      const text = await res.text()
      let message = text
      try {
        message = (JSON.parse(text) as { message?: string }).message ?? text
      } catch {
        // not JSON; keep the raw text
      }
      throw new GitHubError(res.status, `${method} ${path} failed (HTTP ${res.status}): ${message}`)
    }
    return (res.status === 204 ? undefined : await res.json()) as T
  }

  /** Every page of a list endpoint. */
  async paginate<T>(path: string): Promise<T[]> {
    const out: T[] = []
    for (let page = 1; ; page++) {
      const sep = path.includes("?") ? "&" : "?"
      const items = await this.request<T[]>("GET", `${path}${sep}per_page=100&page=${page}`)
      out.push(...items)
      if (items.length < 100) return out
    }
  }
}
