import { describe, it, expect } from 'vitest'
import type { RemoteStore } from '../../src/storage/remote'

export interface ContractSetup {
  remote: RemoteStore
  makePublic: () => RemoteStore
}

export function runContract(name: string, setup: () => Promise<ContractSetup>) {
  describe(`RemoteStore contract: ${name}`, () => {
    it('empty store lists []', async () => {
      const { remote } = await setup()
      expect(await remote.list()).toEqual([])
    })
    it('write then read round-trips UTF-8 and returns sha', async () => {
      const { remote } = await setup()
      const sha = await remote.write('a/b.txt', 'ğüşıöç ✓')
      const got = await remote.read('a/b.txt')
      expect(got).toEqual({ text: 'ğüşıöç ✓', sha })
    })
    it('read missing -> null', async () => {
      const { remote } = await setup()
      expect(await remote.read('nope.txt')).toBeNull()
    })
    it('list returns written files with shas', async () => {
      const { remote } = await setup()
      const s1 = await remote.write('x.txt', '1')
      const s2 = await remote.write('d/y.txt', '2')
      const l = await remote.list()
      expect(l).toHaveLength(2)
      expect(l).toContainEqual({ path: 'x.txt', sha: s1 })
      expect(l).toContainEqual({ path: 'd/y.txt', sha: s2 })
    })
    it('update with correct prevSha changes sha', async () => {
      const { remote } = await setup()
      const s1 = await remote.write('f', 'one')
      const s2 = await remote.write('f', 'two', s1)
      expect(s2).not.toBe(s1)
      expect((await remote.read('f'))?.text).toBe('two')
    })
    it('stale prevSha -> conflict', async () => {
      const { remote } = await setup()
      const s1 = await remote.write('f', 'one')
      await remote.write('f', 'two', s1)
      await expect(remote.write('f', 'three', s1)).rejects.toMatchObject({ code: 'conflict' })
    })
    it('write without prevSha on existing file -> conflict', async () => {
      const { remote } = await setup()
      await remote.write('f', 'one')
      await expect(remote.write('f', 'two')).rejects.toMatchObject({ code: 'conflict' })
    })
    it('remove deletes; stale sha -> conflict', async () => {
      const { remote } = await setup()
      const s1 = await remote.write('f', 'one')
      await expect(remote.remove('f', 'deadbeef')).rejects.toMatchObject({ code: 'conflict' })
      await remote.remove('f', s1)
      expect(await remote.read('f')).toBeNull()
    })
    it('info reports private', async () => {
      const { remote } = await setup()
      expect((await remote.info()).isPrivate).toBe(true)
    })
    it('public repo refuses list/read/write/remove with public-repo', async () => {
      const { makePublic } = await setup()
      const pub = makePublic()
      await expect(pub.list()).rejects.toMatchObject({ code: 'public-repo' })
      await expect(pub.read('f')).rejects.toMatchObject({ code: 'public-repo' })
      await expect(pub.write('f', 'x')).rejects.toMatchObject({ code: 'public-repo' })
      await expect(pub.remove('f', 's')).rejects.toMatchObject({ code: 'public-repo' })
    })
  })
}
