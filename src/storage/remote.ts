export interface RemoteFile {
  path: string
  sha: string
}

export interface RepoInfo {
  isPrivate: boolean
  tokenExpiresAt?: string
}

export interface RemoteStore {
  /** All blobs, recursive; empty repo -> [] */
  list(): Promise<RemoteFile[]>
  /** 404 -> null */
  read(path: string): Promise<{ text: string; sha: string } | null>
  /** Returns the new sha */
  write(path: string, text: string, prevSha?: string): Promise<string>
  remove(path: string, sha: string): Promise<void>
  info(): Promise<RepoInfo>
}

export type RemoteErrorCode =
  | 'auth'
  | 'forbidden'
  | 'rate'
  | 'conflict'
  | 'offline'
  | 'public-repo'
  | 'other'

export class RemoteError extends Error {
  code: RemoteErrorCode
  status?: number
  constructor(code: RemoteErrorCode, message?: string, status?: number) {
    super(message ?? code)
    this.name = 'RemoteError'
    this.code = code
    this.status = status
  }
}
