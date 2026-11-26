import { describe, it, expect, vi } from 'vitest'
import { GitHubStore } from '../../src/storage/github'
import { RemoteError } from '../../src/storage/remote'
import { createFakeGithub } from './fakeGithub'
import { runContract } from './contract'

const TOKEN = 'ghp_secrettoken123'
const mk = (f: typeof fetch, extra: object = {}) =>
  new GitHubStore({ owner: 'o', repo: 'r', token: TOKEN, fetchImpl: f, ...extra })

runContract('GitHubStore (fake GitHub)', async () => {
  const gh = createFakeGithub()
  const pub = createFakeGithub()
  pub.setPrivate(false)
  return { remote: mk(gh.fetch), makePublic: () => mk(pub.fetch) }
})

const res = (status: number, body: unknown = {}, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers })

describe('GitHubStore requests', () => {
  it('sends required headers, literal message, branch, sha', async () => {
    const gh = createFakeGithub()
    const s = mk(gh.fetch, { branch: 'dev' })
    const sha = await s.write('a b/c.txt', 'x')
    await s.write('a b/c.txt', 'y', sha)
    const puts = gh.requests.filter((r) => r.method === 'PUT')
    expect(puts[0].url).toContain('/contents/a%20b/c.txt')
    expect(puts[0].body).toMatchObject({ message: 'sync', branch: 'dev' })
    expect(puts[0].body.sha).toBeUndefined()
    expect(puts[1].body.sha).toBe(sha)
  })
  it('header values', async () => {
    let init: RequestInit | undefined
    const s = mk((async (_u: any, i: any) => {
      init = i
      return res(200, { private: true })
    }) as typeof fetch)
    await s.info()
    expect(init?.headers).toMatchObject({
      Authorization: `Bearer ${TOKEN}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    })
    expect(init?.cache).toBe('no-store')
  })
  it('list filters out non-blob entries', async () => {
    const gh = createFakeGithub()
    gh.files.set('a/b', '1')
    expect(await mk(gh.fetch).list()).toHaveLength(1)
  })
  it('remove sends message, sha, branch', async () => {
    const gh = createFakeGithub()
    const s = mk(gh.fetch)
    const sha = await s.write('f', 'x')
    await s.remove('f', sha)
    const del = gh.requests.find((r) => r.method === 'DELETE')!
    expect(del.body).toEqual({ message: 'sync', sha, branch: 'main' })
  })
  it('large file: falls back to blob API', async () => {
    const calls: string[] = []
    const s = mk((async (u: any) => {
      const url = String(u)
      calls.push(url)
      if (url.endsWith('/repos/o/r')) return res(200, { private: true })
      if (url.includes('/contents/')) return res(200, { sha: 'abc', size: 2000000, content: '', encoding: 'none' })
      return res(200, { content: btoa('big'), encoding: 'base64' })
    }) as typeof fetch)
    expect(await s.read('big.bin')).toEqual({ text: 'big', sha: 'abc' })
    expect(calls.at(-1)).toContain('/git/blobs/abc')
  })
})

describe('GitHubStore info and privacy', () => {
  it('surfaces token expiry header', async () => {
    const s = mk((async () =>
      res(200, { private: true }, { 'github-authentication-token-expiration': '2026-12-31 00:00:00 UTC' })) as typeof fetch)
    expect(await s.info()).toEqual({ isPrivate: true, tokenExpiresAt: '2026-12-31 00:00:00 UTC' })
  })
  it('no expiry header -> undefined', async () => {
    const s = mk((async () => res(200, { private: true })) as typeof fetch)
    expect((await s.info()).tokenExpiresAt).toBeUndefined()
  })
  it('public repo: refuses and never sends PUT', async () => {
    const gh = createFakeGithub()
    gh.setPrivate(false)
    const s = mk(gh.fetch)
    await expect(s.write('f', 'secret')).rejects.toMatchObject({ code: 'public-repo' })
    expect(gh.requests.some((r) => r.method !== 'GET')).toBe(false)
    expect(gh.requests.some((r) => r.url.includes('/contents/'))).toBe(false)
  })
  it('info is fetched once per instance', async () => {
    const gh = createFakeGithub()
    const s = mk(gh.fetch)
    await s.list()
    await s.write('f', 'x')
    await s.read('f')
    expect(gh.requests.filter((r) => r.url.endsWith('/repos/o/r'))).toHaveLength(1)
  })
  it('failed info is not cached and propagates its error', async () => {
    let n = 0
    const s = mk((async () => (n++ === 0 ? res(401) : res(200, { private: true }))) as typeof fetch)
    await expect(s.list()).rejects.toMatchObject({ code: 'auth' })
    await expect(s.info()).resolves.toMatchObject({ isPrivate: true })
  })
})

describe('GitHubStore error mapping', () => {
  const store = (contentsStatus: number, headers: Record<string, string> = {}) =>
    mk((async (u: any) =>
      String(u).endsWith('/repos/o/r') ? res(200, { private: true }) : res(contentsStatus, {}, headers)) as typeof fetch)

  it.each([
    [401, {}, 'auth'],
    [403, { 'x-ratelimit-remaining': '0' }, 'rate'],
    [403, { 'x-ratelimit-remaining': '12' }, 'forbidden'],
    [403, {}, 'forbidden'],
    [429, {}, 'rate'],
    [500, {}, 'other'],
  ])('read %i %j -> %s', async (status, headers, code) => {
    const e = await store(status, headers).read('f').catch((x) => x)
    expect(e).toBeInstanceOf(RemoteError)
    expect(e.code).toBe(code)
    expect(e.status).toBe(status)
    expect(e.message).not.toContain(TOKEN)
  })
  it('404 on read -> null', async () => {
    expect(await store(404).read('f')).toBeNull()
  })
  it('404 elsewhere -> other with status', async () => {
    await expect(store(404).write('f', 'x')).rejects.toMatchObject({ code: 'other', status: 404 })
    await expect(store(404).remove('f', 's')).rejects.toMatchObject({ code: 'other', status: 404 })
  })
  it.each([409, 422])('%i on PUT/DELETE -> conflict', async (status) => {
    await expect(store(status).write('f', 'x', 's')).rejects.toMatchObject({ code: 'conflict', status })
    await expect(store(status).remove('f', 's')).rejects.toMatchObject({ code: 'conflict', status })
  })
  it('409 on tree -> empty list', async () => {
    const s = mk((async (u: any) =>
      String(u).endsWith('/repos/o/r') ? res(200, { private: true }) : res(409)) as typeof fetch)
    expect(await s.list()).toEqual([])
  })
  it('fetch TypeError -> offline (token not leaked)', async () => {
    const s = mk((async () => {
      throw new TypeError(`Failed to fetch ${TOKEN}`)
    }) as typeof fetch)
    const e = await s.info().catch((x) => x)
    expect(e.code).toBe('offline')
    expect(e.message).not.toContain(TOKEN)
  })
})

describe('GitHubStore request timeout', () => {
  it('a request that does not answer within 30 s fails as offline and is aborted', async () => {
    vi.useFakeTimers()
    try {
      let signal: AbortSignal | undefined
      const s = mk(((_u: any, i: any) => {
        signal = i.signal
        return new Promise<Response>(() => undefined) // never answers, ignores the signal
      }) as typeof fetch)
      const p = s.info()
      const seen = p.then(() => 'resolved', (e) => e)
      await vi.advanceTimersByTimeAsync(29_999)
      expect(signal?.aborted).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      const e = await seen
      expect(e).toBeInstanceOf(RemoteError)
      expect((e as RemoteError).code).toBe('offline')
      expect(signal?.aborted).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a body that stalls after the headers also times out', async () => {
    vi.useFakeTimers()
    try {
      const stalled = { ok: true, status: 200, headers: new Headers(), json: () => new Promise(() => undefined) } as unknown as Response
      const s = mk((async () => stalled) as typeof fetch)
      const seen = s.info().then(() => 'resolved', (e) => e)
      await vi.advanceTimersByTimeAsync(30_000)
      expect(((await seen) as RemoteError).code).toBe('offline')
    } finally {
      vi.useRealTimers()
    }
  })

  it('a fast answer clears the timer', async () => {
    vi.useFakeTimers()
    try {
      const s = mk((async () => res(200, { private: true })) as typeof fetch)
      expect((await s.info()).isPrivate).toBe(true)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})
