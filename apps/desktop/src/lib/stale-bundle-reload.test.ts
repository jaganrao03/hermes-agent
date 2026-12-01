import { describe, expect, it, vi } from 'vitest'

import { installStaleBundleReload, reloadForStaleBundle } from './stale-bundle-reload'

const memory = () => {
  const data = new Map<string, string>()

  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value)
  }
}

describe('stale bundle reload', () => {
  it('reloads on the first failure, then refuses inside the window so a missing chunk cannot loop', () => {
    const storage = memory()
    const reload = vi.fn()
    let t = 1_000_000

    expect(reloadForStaleBundle({ now: () => t, reload, storage })).toBe(true)
    expect(reloadForStaleBundle({ now: () => (t += 5_000), reload, storage })).toBe(false)
    expect(reload).toHaveBeenCalledTimes(1)

    // A genuinely later failure (a new deploy, a new stale tab) is allowed again.
    expect(reloadForStaleBundle({ now: () => (t += 60_000), reload, storage })).toBe(true)
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it('listens for vite:preloadError and stops when disposed', () => {
    sessionStorage.clear()

    const reload = vi.fn()
    const original = window.location

    Object.defineProperty(window, 'location', { configurable: true, value: { ...original, reload } })

    const dispose = installStaleBundleReload()

    window.dispatchEvent(new Event('vite:preloadError'))
    expect(reload).toHaveBeenCalledTimes(1)

    dispose()
    sessionStorage.clear()
    window.dispatchEvent(new Event('vite:preloadError'))
    expect(reload).toHaveBeenCalledTimes(1)

    Object.defineProperty(window, 'location', { configurable: true, value: original })
  })
})
