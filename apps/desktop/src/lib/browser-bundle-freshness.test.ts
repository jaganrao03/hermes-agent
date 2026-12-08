// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { HermesApiRequest } from '@/global'

import { createBundleFreshness, loadedEntryAsset } from './browser-bundle-freshness'

type Api = <T>(request: HermesApiRequest) => Promise<T>

function pageWithEntry(href: string | null) {
  document.head.innerHTML = href ? `<script type="module" src="${href}"></script>` : ''
}

/** One canned reply per poll, then repeats the last one. */
function bridge(replies: Array<string | null>) {
  const paths: string[] = []
  let index = 0

  const api = (async <T,>(request: HermesApiRequest): Promise<T> => {
    paths.push(request.path)

    return { asset: replies[Math.min(index++, replies.length - 1)] } as T
  }) as Api & { paths: string[] }

  api.paths = paths

  return api
}

const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0))

async function focus() {
  await settle()
  window.dispatchEvent(new Event('focus'))
  await settle()
}

let guard: { stop: () => void } | null = null

beforeEach(() => {
  document.head.innerHTML = ''
  document.body.innerHTML = ''
  window.sessionStorage.clear()
})

afterEach(() => {
  guard?.stop()
  guard = null
  vi.unstubAllGlobals()
})

describe('loadedEntryAsset', () => {
  it('reduces the entry module href to its hashed basename', () => {
    pageWithEntry('/webapp/assets/index-Dd70qvOH.js')

    expect(loadedEntryAsset()).toBe('index-Dd70qvOH.js')
  })

  it('ignores a dev-server entry', () => {
    document.head.innerHTML = '<script type="module" src="/src/entry.ts"></script>'

    expect(loadedEntryAsset()).toBeNull()
  })
})

describe('bundle freshness guard', () => {
  // An installed Webapp is backgrounded, not reloaded: it can keep running a bundle from
  // hours ago, so a shipped fix looks inert on the phone while the same build behaves on a
  // desktop. Two consecutive mismatches reload the tab; one stale answer does not.
  it('reloads after two consecutive mismatches', async () => {
    pageWithEntry('/webapp/assets/index-old.js')
    const api = bridge(['index-new.js'])
    const reload = vi.fn()

    guard = createBundleFreshness(api, { reload })
    await vi.waitFor(() => expect(api.paths).toHaveLength(1))
    expect(api.paths[0]).toContain('loaded=index-old.js')
    expect(reload).not.toHaveBeenCalled()

    await focus()
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1))
  })

  it('defers the upgrade while work is in progress', async () => {
    pageWithEntry('/assets/index-old.js')
    const api = bridge(['index-new.js'])
    const reload = vi.fn()
    let idle = false
    guard = createBundleFreshness(api, { canReload: () => idle, reload })
    await vi.waitFor(() => expect(api.paths).toHaveLength(1))

    await focus()
    await vi.waitFor(() => expect(api.paths).toHaveLength(2))
    expect(reload).not.toHaveBeenCalled()

    idle = true
    await focus()
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1))
  })

  it('stays put while the served bundle matches', async () => {
    pageWithEntry('/webapp/assets/index-same.js')
    const api = bridge(['index-same.js'])
    const reload = vi.fn()

    guard = createBundleFreshness(api, { reload })
    await vi.waitFor(() => expect(api.paths).toHaveLength(1))

    await focus()
    await focus()
    await new Promise(resolve => setTimeout(resolve, 20))

    expect(reload).not.toHaveBeenCalled()
  })

  it('reports its viewport and open overlays with the poll', async () => {
    pageWithEntry('/webapp/assets/index-a.js')
    document.body.innerHTML = '<div data-narrow-overlay="sessions"></div>'
    const api = bridge(['index-a.js'])

    guard = createBundleFreshness(api, { reload: vi.fn() })
    await vi.waitFor(() => expect(api.paths).toHaveLength(1))

    expect(api.paths[0]).toContain('narrow=')
    expect(api.paths[0]).toContain('vw=')
    expect(api.paths[0]).toContain(`ov=${encodeURIComponent('sessions')}`)
  })

  it('never loops on a server that keeps naming another bundle', async () => {
    pageWithEntry('/webapp/assets/index-stuck.js')
    const api = bridge(['index-other.js'])
    const reload = vi.fn()

    guard = createBundleFreshness(api, { reload })
    await vi.waitFor(() => expect(api.paths).toHaveLength(1))
    await focus()
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1))

    guard.stop()
    // A fresh guard on the same tab must not reload again for the same target.
    guard = createBundleFreshness(api, { reload })
    await new Promise(resolve => setTimeout(resolve, 30))

    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('does nothing on the dev server, where the entry is not hashed', async () => {
    document.head.innerHTML = '<script type="module" src="/src/entry.ts"></script>'
    const api = bridge(['index-new.js'])
    const reload = vi.fn()

    guard = createBundleFreshness(api, { reload })
    await new Promise(resolve => setTimeout(resolve, 20))

    expect(api.paths).toHaveLength(0)
    expect(reload).not.toHaveBeenCalled()
  })

  // The reload must work against a backend that predates the build route: it reads the
  // SPA document instead, so the very first deploy that ships this guard is not the one
  // deploy that cannot see itself.
  it('falls back to the SPA document when the backend has no build route', async () => {
    pageWithEntry('/webapp/assets/index-old.js')

    const api = (async () => {
      throw new Error('404 Not Found')
    }) as unknown as Api

    const fetcher = vi.fn(
      async () => new Response('<script type="module" src="/webapp/assets/index-new.js"></script>', { status: 200 })
    )

    vi.stubGlobal('fetch', fetcher)
    const reload = vi.fn()

    guard = createBundleFreshness(api, { indexPath: '/webapp/', reload })
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalled())
    expect(reload).not.toHaveBeenCalled()

    await focus()
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1))
  })
})
