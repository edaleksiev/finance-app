import { RemoteError } from './remote'
import type { RemoteFile, RemoteStore, RepoInfo } from './remote'

const API = 'https://api.github.com'
/** Every GitHub request (including its body) must finish within this time. */
export const FETCH_TIMEOUT_MS = 30_000

function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(bin)
}

function fromBase64(b64: string): string {
  const bin = atob(b64.replace(/\s+/g, ''))
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new TextDecoder().decode(bytes)
}

function encodePath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/')
}

interface Res {
  status: number
  headers: Headers
  json: any
}

export class GitHubStore implements RemoteStore {
  private owner: string
  private repo: string
  private token: string
  private branch: string
  private fetchImpl: typeof fetch
  private infoPromise: Promise<RepoInfo> | null = null

  constructor(cfg: { owner: string; repo: string; token: string; branch?: string; fetchImpl?: typeof fetch }) {
    this.owner = cfg.owner
    this.repo = cfg.repo
    this.token = cfg.token
    this.branch = cfg.branch ?? 'main'
    this.fetchImpl = cfg.fetchImpl ?? globalThis.fetch.bind(globalThis)
  }

  private repoUrl(suffix = ''): string {
    return `${API}/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}${suffix}`
  }

  /** Performs a request; throws mapped RemoteError unless status is in `accept`. */
  private async call(method: string, url: string, body?: unknown, accept: number[] = []): Promise<Res> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    }
    const init: RequestInit = { method, headers, cache: 'no-store' }
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json'
      init.body = JSON.stringify(body)
    }
    // a request (headers and body) that takes longer than FETCH_TIMEOUT_MS is aborted and reported as offline
    const ctrl = new AbortController()
    init.signal = ctrl.signal
    let timer: ReturnType<typeof setTimeout> | undefined
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        ctrl.abort()
        reject(new RemoteError('offline', 'timeout'))
      }, FETCH_TIMEOUT_MS)
    })
    timedOut.catch(() => undefined)
    try {
      let resp: Response
      try {
        resp = await Promise.race([this.fetchImpl(url, init), timedOut])
      } catch (e) {
        if (e instanceof RemoteError) throw e
        if (ctrl.signal.aborted || e instanceof TypeError) throw new RemoteError('offline')
        throw new RemoteError('other')
      }
      if (!resp.ok && !accept.includes(resp.status)) {
        throw this.mapError(method, resp)
      }
      let json: any = null
      try {
        json = await Promise.race([resp.json(), timedOut])
      } catch (e) {
        if (e instanceof RemoteError || ctrl.signal.aborted) throw new RemoteError('offline', 'timeout')
        json = null
      }
      return { status: resp.status, headers: resp.headers, json }
    } finally {
      clearTimeout(timer)
    }
  }

  private mapError(method: string, resp: Response): RemoteError {
    const s = resp.status
    const write = method === 'PUT' || method === 'DELETE'
    if (s === 401) return new RemoteError('auth', 'auth', s)
    if (s === 403) {
      if (resp.headers.get('x-ratelimit-remaining') === '0') return new RemoteError('rate', 'rate', s)
      return new RemoteError('forbidden', 'forbidden', s)
    }
    if (s === 429) return new RemoteError('rate', 'rate', s)
    if (write && (s === 409 || s === 422)) return new RemoteError('conflict', 'conflict', s)
    return new RemoteError('other', `http ${s}`, s)
  }

  info(): Promise<RepoInfo> {
    if (!this.infoPromise) {
      const p = this.call('GET', this.repoUrl()).then((r) => {
        const info: RepoInfo = { isPrivate: r.json?.private === true }
        const exp = r.headers.get('github-authentication-token-expiration')
        if (exp) info.tokenExpiresAt = exp
        return info
      })
      this.infoPromise = p
      p.catch(() => {
        if (this.infoPromise === p) this.infoPromise = null
      })
    }
    return this.infoPromise
  }

  private async ensurePrivate(): Promise<void> {
    const info = await this.info()
    if (!info.isPrivate) throw new RemoteError('public-repo')
  }

  async list(): Promise<RemoteFile[]> {
    await this.ensurePrivate()
    const r = await this.call(
      'GET',
      this.repoUrl(`/git/trees/${encodeURIComponent(this.branch)}?recursive=1`),
      undefined,
      [409],
    )
    if (r.status === 409) return []
    const tree: any[] = Array.isArray(r.json?.tree) ? r.json.tree : []
    return tree.filter((t) => t.type === 'blob').map((t) => ({ path: t.path as string, sha: t.sha as string }))
  }

  async read(path: string): Promise<{ text: string; sha: string } | null> {
    await this.ensurePrivate()
    const r = await this.call(
      'GET',
      this.repoUrl(`/contents/${encodePath(path)}?ref=${encodeURIComponent(this.branch)}`),
      undefined,
      [404],
    )
    if (r.status === 404) return null
    const sha: string = r.json.sha
    if (r.json.encoding === 'none' || (r.json.content === '' && r.json.size > 0)) {
      const b = await this.call('GET', this.repoUrl(`/git/blobs/${encodeURIComponent(sha)}`))
      return { text: fromBase64(b.json.content ?? ''), sha }
    }
    return { text: fromBase64(r.json.content ?? ''), sha }
  }

  async write(path: string, text: string, prevSha?: string): Promise<string> {
    await this.ensurePrivate()
    const body: Record<string, string> = { message: 'sync', content: toBase64(text), branch: this.branch }
    if (prevSha !== undefined) body.sha = prevSha
    const r = await this.call('PUT', this.repoUrl(`/contents/${encodePath(path)}`), body)
    return r.json.content.sha as string
  }

  async remove(path: string, sha: string): Promise<void> {
    await this.ensurePrivate()
    await this.call('DELETE', this.repoUrl(`/contents/${encodePath(path)}`), {
      message: 'sync',
      sha,
      branch: this.branch,
    })
  }
}
