import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { browserApi, type BrowserBootstrap } from './browser-transport'

const bootstrap: BrowserBootstrap = { authRequired: false, basePath: '', privateSession: true, token: 'session' }

const fetchMock = vi.fn<(url: URL, init?: RequestInit) => Promise<Response>>()
let release: Array<() => void> = []

/** A fetch that answers only when the test lets it, so "in flight" is something the test controls. */
const hold = (body: unknown, status = 200) =>
  fetchMock.mockImplementationOnce(
    () =>
      new Promise<Response>(resolve => {
        release.push(() => resolve(new Response(JSON.stringify(body), { status })))
      })
  )

const flush = async () => {
  release.splice(0).forEach(fn => fn())
  await new Promise(resolve => setTimeout(resolve, 0))
}

beforeEach(() => {
  release = []
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('browserApi in-flight GET sharing', () => {
  it('sends one request for identical GETs issued together, and each caller gets its own object', async () => {
    hold({ model: 'm', nested: { n: 1 } })

    const calls = Promise.all([
      browserApi<{ nested: { n: number } }>(bootstrap, { path: '/api/config' }),
      browserApi<{ nested: { n: number } }>(bootstrap, { path: '/api/config' }),
      browserApi<{ nested: { n: number } }>(bootstrap, { path: '/api/config' })
    ])

    await flush()
    const [a, b, c] = await calls

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(a).toEqual({ model: 'm', nested: { n: 1 } })

    // Independent copies: mutating one consumer's result cannot leak into another's.
    a.nested.n = 99
    expect(b.nested.n).toBe(1)
    expect(c.nested.n).toBe(1)
  })

  it('keeps different paths and different profiles apart', async () => {
    hold({ ok: 1 })
    hold({ ok: 2 })
    hold({ ok: 3 })

    const calls = Promise.all([
      browserApi(bootstrap, { path: '/api/config' }),
      browserApi(bootstrap, { path: '/api/status' }),
      browserApi(bootstrap, { path: '/api/config', profile: 'work' })
    ])

    await flush()
    await calls
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('never serves a finished response: the next GET goes to the network again', async () => {
    hold({ v: 1 })
    const first = browserApi(bootstrap, { path: '/api/config' })
    await flush()
    await first

    hold({ v: 2 })
    const second = browserApi(bootstrap, { path: '/api/config' })
    await flush()

    await expect(second).resolves.toEqual({ v: 2 })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('does not let a read issued after a write join a read that began before it', async () => {
    hold({ v: 'before-write' })
    const stale = browserApi(bootstrap, { path: '/api/config' })

    fetchMock.mockImplementationOnce(async () => new Response('{"saved":true}'))
    await browserApi(bootstrap, { body: { a: 1 }, method: 'PUT', path: '/api/config' })

    hold({ v: 'after-write' })
    const fresh = browserApi(bootstrap, { path: '/api/config' })

    await flush()
    await expect(stale).resolves.toEqual({ v: 'before-write' })
    await expect(fresh).resolves.toEqual({ v: 'after-write' })
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('shares a failure with every waiter and then recovers on the next call', async () => {
    hold({ detail: 'nope' }, 500)

    const calls = Promise.allSettled([
      browserApi(bootstrap, { path: '/api/sessions' }),
      browserApi(bootstrap, { path: '/api/sessions' })
    ])

    await flush()
    const settled = await calls

    expect(settled.map(s => s.status)).toEqual(['rejected', 'rejected'])
    expect(fetchMock).toHaveBeenCalledTimes(1)

    hold({ ok: true })
    const retry = browserApi(bootstrap, { path: '/api/sessions' })
    await flush()
    await expect(retry).resolves.toEqual({ ok: true })
  })

  it('never shares the served-profile reads: their callers own freshness', async () => {
    for (let i = 0; i < 4; i++) {
      hold({ profiles: [] })
    }

    const calls = Promise.all([
      browserApi(bootstrap, { path: '/api/profiles' }),
      browserApi(bootstrap, { path: '/api/profiles' }),
      browserApi(bootstrap, { path: '/api/status' }),
      browserApi(bootstrap, { path: '/api/status?x=1' })
    ])

    await flush()
    await calls
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })

  it('never shares POSTs', async () => {
    fetchMock.mockImplementation(async () => new Response('{"ok":true}'))
    await Promise.all([
      browserApi(bootstrap, { body: { x: 1 }, method: 'POST', path: '/api/things' }),
      browserApi(bootstrap, { body: { x: 1 }, method: 'POST', path: '/api/things' })
    ])
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})
