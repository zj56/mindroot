/**
 * GitHub REST API (Git Data) transport for GitHub sync.
 *
 * Requests go straight from the browser to api.github.com with the user's own token. The token only ever sits in
 * the Authorization header; it is never put into an error message.
 */
import { GitHubConflictError, GitHubError, type GitHubPutChange, type GitHubRemote, type GitHubRemoteFile } from './github'

export interface GitHubApiOptions {
  token: string
  owner: string
  repo: string
  branch: string
  apiBase?: string
  fetch?: typeof fetch
}

const DEFAULT_API = 'https://api.github.com'

export class GitHubApi implements GitHubRemote {
  private token: string
  private owner: string
  private repo: string
  private branch: string
  private apiBase: string
  private fetch: typeof fetch

  constructor(o: GitHubApiOptions) {
    this.token = o.token
    this.owner = o.owner
    this.repo = o.repo
    this.branch = o.branch
    this.apiBase = (o.apiBase ?? DEFAULT_API).replace(/\/+$/, '')
    this.fetch = o.fetch ?? ((...args) => fetch(...args))
  }

  private get encRef(): string {
    return this.branch.split('/').map(encodeURIComponent).join('/')
  }

  private url(path: string): string {
    return `${this.apiBase}/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}${path}`
  }

  private headers(accept = 'application/vnd.github+json'): Record<string, string> {
    return {
      Authorization: `Bearer ${this.token}`,
      Accept: accept,
      'Content-Type': 'application/json',
      'X-GitHub-Api-Version': '2022-11-28',
    }
  }

  private async request(method: string, path: string, body?: unknown, accept?: string): Promise<Response> {
    let res: Response
    try {
      res = await this.fetch(this.url(path), {
        method,
        headers: this.headers(accept),
        body: body === undefined ? undefined : JSON.stringify(body),
      })
    } catch {
      throw new GitHubError('无法连接 GitHub，请检查网络连接后重试。', 0, true)
    }
    if (!res.ok) throw new GitHubError(await this.describe(res), res.status, true)
    return res
  }

  private async json<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.request(method, path, body)
    return (await res.json()) as T
  }

  private async describe(res: Response): Promise<string> {
    let msg = ''
    try {
      const text = await res.text()
      try {
        const j = JSON.parse(text) as { message?: unknown }
        if (typeof j?.message === 'string') msg = j.message
      } catch {
        msg = text.slice(0, 200)
      }
    } catch {
      /* ignore unreadable body */
    }
    const target = `${this.owner}/${this.repo}`
    if (res.status === 401) return 'GitHub Token 无效或已过期，请重新生成并填写。'
    if (res.status === 403 || res.status === 429) {
      const remaining = res.headers.get('x-ratelimit-remaining')
      if (remaining === '0' || /rate limit/i.test(msg)) return 'GitHub API 请求次数已达上限，请稍后再试。'
      return `没有权限访问仓库 ${target}。请确认 Token 具有该仓库的 Contents 读写权限。`
    }
    if (res.status === 404) return `找不到仓库或分支（${target}@${this.branch}），或 Token 没有访问该仓库的权限。`
    if (res.status === 422) return `GitHub 拒绝了请求${msg ? `：${msg}` : '（分支可能已更新）。'}`
    if (res.status >= 500) return `GitHub 服务暂时不可用（${res.status}），请稍后再试。`
    return `GitHub API 错误（${res.status}）${msg ? `：${msg}` : ''}`
  }

  async list(dir: string): Promise<GitHubRemoteFile[]> {
    const ref = await this.json<{ object: { sha: string } }>('GET', `/git/ref/heads/${this.encRef}`)
    const commit = await this.json<{ tree: { sha: string } }>('GET', `/git/commits/${ref.object.sha}`)
    const tree = await this.json<{ tree: { path: string; type: string; sha: string; size?: number }[]; truncated?: boolean }>(
      'GET',
      `/git/trees/${commit.tree.sha}?recursive=1`,
    )
    if (tree.truncated) throw new GitHubError('仓库文件过多，GitHub 无法一次列出全部文件。', 0, true)
    const clean = dir.replace(/^\/+|\/+$/g, '')
    const prefix = clean ? `${clean}/` : ''
    return tree.tree
      .filter((f) => f.type === 'blob' && (!prefix || f.path === clean || f.path.startsWith(prefix)))
      .map((f) => ({ path: f.path, sha: f.sha, size: f.size }))
  }

  async readText(sha: string): Promise<string> {
    const res = await this.request('GET', `/git/blobs/${encodeURIComponent(sha)}`, undefined, 'application/vnd.github.raw+json')
    const buf = await res.arrayBuffer()
    return new TextDecoder('utf-8').decode(buf)
  }

  async readBytes(sha: string): Promise<Uint8Array> {
    const res = await this.request('GET', `/git/blobs/${encodeURIComponent(sha)}`, undefined, 'application/vnd.github.raw+json')
    return new Uint8Array(await res.arrayBuffer())
  }

  async putFiles(changes: GitHubPutChange[], message: string): Promise<{ commitSha: string; shas: Record<string, string> }> {
    const ref = await this.json<{ object: { sha: string } }>('GET', `/git/ref/heads/${this.encRef}`)
    const parentSha = ref.object.sha
    const head = await this.json<{ tree: { sha: string } }>('GET', `/git/commits/${parentSha}`)
    const entries: { path: string; mode: string; type: string; sha: string | null }[] = []
    const shas: Record<string, string> = {}
    for (const c of changes) {
      if (c.delete) {
        entries.push({ path: c.path, mode: '100644', type: 'blob', sha: null })
        continue
      }
      let blob: { sha: string }
      if (c.text !== undefined) blob = await this.json('POST', '/git/blobs', { content: c.text, encoding: 'utf-8' })
      else if (c.bytes) blob = await this.json('POST', '/git/blobs', { content: bytesToBase64(c.bytes), encoding: 'base64' })
      else continue
      entries.push({ path: c.path, mode: '100644', type: 'blob', sha: blob.sha })
      shas[c.path] = blob.sha
    }
    if (!entries.length) return { commitSha: parentSha, shas }

    const tree = await this.json<{ sha: string }>('POST', '/git/trees', { base_tree: head.tree.sha, tree: entries })
    const commit = await this.json<{ sha: string }>('POST', '/git/commits', { message, tree: tree.sha, parents: [parentSha] })

    let res: Response
    try {
      res = await this.fetch(this.url(`/git/refs/heads/${this.encRef}`), {
        method: 'PATCH',
        headers: this.headers(),
        body: JSON.stringify({ sha: commit.sha, force: false }),
      })
    } catch {
      throw new GitHubError('无法连接 GitHub，请检查网络连接后重试。', 0, true)
    }
    if (res.status === 409 || res.status === 422) {
      const text = await res.text()
      if (res.status === 409 || /fast.?forward|conflict/i.test(text)) throw new GitHubConflictError()
      throw new GitHubError(`GitHub 拒绝了请求${text ? `：${text.slice(0, 200)}` : ''}`, res.status, true)
    }
    if (!res.ok) throw new GitHubError(await this.describe(res), res.status, true)
    return { commitSha: commit.sha, shas }
  }
}

/** Base64 of raw bytes. Chunks are multiples of 3 bytes, so no padding appears in the middle. */
export function bytesToBase64(bytes: Uint8Array): string {
  const parts: string[] = []
  for (let i = 0; i < bytes.length; i += 0x6000) {
    const chunk = bytes.subarray(i, i + 0x6000)
    let bin = ''
    for (let j = 0; j < chunk.length; j += 0x8000) bin += String.fromCharCode(...chunk.subarray(j, j + 0x8000))
    parts.push(btoa(bin))
  }
  return parts.join('')
}
