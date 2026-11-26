import { describe, it, expect } from 'vitest'
import { MemoryRemote } from '../../src/storage/memoryRemote'
import { RemoteError } from '../../src/storage/remote'
import { runContract } from './contract'

runContract('MemoryRemote', async () => ({ remote: new MemoryRemote(), makePublic: () => new MemoryRemote({ isPrivate: false }) }))

describe('MemoryRemote specifics', () => {
  it('failNext throws the code once, for any method', async () => {
    const m = new MemoryRemote()
    m.failNext('offline')
    await expect(m.list()).rejects.toMatchObject({ code: 'offline' })
    await expect(m.list()).resolves.toEqual([])
    m.failNext('auth')
    await expect(m.info()).rejects.toBeInstanceOf(RemoteError)
  })
  it('sha changes with content', async () => {
    const m = new MemoryRemote()
    const a = await m.write('f', 'one')
    const b = await m.write('f', 'two', a)
    expect(a).not.toBe(b)
  })
})
