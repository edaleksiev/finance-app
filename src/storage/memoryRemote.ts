import { RemoteError } from './remote'
import type { RemoteErrorCode, RemoteFile, RemoteStore, RepoInfo } from './remote'

async function sha1Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('')
}

export class MemoryRemote implements RemoteStore {
  private files = new Map<string, { text: string; sha: string }>()
  private isPrivate: boolean
  private failure: RemoteErrorCode | null = null

  constructor(opts?: { isPrivate?: boolean }) {
    this.isPrivate = opts?.isPrivate ?? true
  }

  failNext(code: RemoteErrorCode): void {
    this.failure = code
  }

  private check(): void {
    if (this.failure) {
      const code = this.failure
      this.failure = null
      throw new RemoteError(code)
    }
  }

  private checkPrivate(): void {
    if (!this.isPrivate) throw new RemoteError('public-repo')
  }

  async list(): Promise<RemoteFile[]> {
    this.check()
    this.checkPrivate()
    return [...this.files].map(([path, f]) => ({ path, sha: f.sha }))
  }

  async read(path: string): Promise<{ text: string; sha: string } | null> {
    this.check()
    this.checkPrivate()
    const f = this.files.get(path)
    return f ? { text: f.text, sha: f.sha } : null
  }

  async write(path: string, text: string, prevSha?: string): Promise<string> {
    this.check()
    this.checkPrivate()
    const cur = this.files.get(path)
    if (cur) {
      if (prevSha === undefined || prevSha !== cur.sha) throw new RemoteError('conflict', undefined, 409)
    } else if (prevSha !== undefined) {
      throw new RemoteError('conflict', undefined, 422)
    }
    const sha = await sha1Hex(text)
    this.files.set(path, { text, sha })
    return sha
  }

  async remove(path: string, sha: string): Promise<void> {
    this.check()
    this.checkPrivate()
    const cur = this.files.get(path)
    if (!cur) throw new RemoteError('other', 'not found', 404)
    if (cur.sha !== sha) throw new RemoteError('conflict', undefined, 409)
    this.files.delete(path)
  }

  async info(): Promise<RepoInfo> {
    this.check()
    return { isPrivate: this.isPrivate }
  }
}
