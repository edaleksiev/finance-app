import { createHash } from 'node:crypto'

export interface FakeGithub {
  fetch: typeof fetch
  files: Map<string, string>
  requests: { method: string; url: string; body?: any }[]
  setPrivate(v: boolean): void
}

function gitSha(text: string): string {
  const buf = Buffer.from(text, 'utf8')
  return createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex')
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers })
}

/** Minimal in-memory simulation of the GitHub endpoints used by GitHubStore. */
export function createFakeGithub(owner = 'o', repo = 'r'): FakeGithub {
  const files = new Map<string, string>()
  const requests: FakeGithub['requests'] = []
  let isPrivate = true
  const base = `https://api.github.com/repos/${owner}/${repo}`

  const impl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    requests.push({ method, url, body })
    if (!url.startsWith(base)) return json(404, {})
    const rest = url.slice(base.length)
    if (rest === '') return json(200, { private: isPrivate })
    if (rest.startsWith('/git/trees/')) {
      if (files.size === 0) return json(409, { message: 'Git Repository is empty.' })
      return json(200, {
        tree: [
          { path: 'dir', type: 'tree', sha: 'x' },
          ...[...files].map(([path, t]) => ({ path, type: 'blob', sha: gitSha(t) })),
        ],
      })
    }
    if (rest.startsWith('/git/blobs/')) {
      const sha = rest.slice('/git/blobs/'.length)
      for (const t of files.values()) {
        if (gitSha(t) === sha) return json(200, { content: Buffer.from(t).toString('base64'), encoding: 'base64' })
      }
      return json(404, {})
    }
    if (rest.startsWith('/contents/')) {
      const path = decodeURIComponent(rest.slice('/contents/'.length).split('?')[0])
      const cur = files.get(path)
      if (method === 'GET') {
        if (cur === undefined) return json(404, {})
        const b64 = Buffer.from(cur).toString('base64').replace(/(.{60})/g, '$1\n')
        return json(200, { sha: gitSha(cur), size: Buffer.byteLength(cur), content: b64, encoding: 'base64' })
      }
      if (method === 'PUT') {
        if (cur !== undefined && body.sha !== gitSha(cur)) return json(409, {})
        if (cur === undefined && body.sha !== undefined) return json(422, {})
        const text = Buffer.from(body.content, 'base64').toString('utf8')
        files.set(path, text)
        return json(200, { content: { sha: gitSha(text) } })
      }
      if (method === 'DELETE') {
        if (cur === undefined) return json(404, {})
        if (body.sha !== gitSha(cur)) return json(409, {})
        files.delete(path)
        return json(200, {})
      }
    }
    return json(404, {})
  }
  return {
    fetch: impl as typeof fetch,
    files,
    requests,
    setPrivate: (v) => {
      isPrivate = v
    },
  }
}
