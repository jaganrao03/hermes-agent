import { afterEach, describe, expect, it, vi } from 'vitest'

// Every test starts from a cold module graph: nothing imported `./catalog`
// (the eager, priming map), so non-English bundles are genuinely not loaded.
afterEach(() => {
  vi.resetModules()
  vi.doUnmock('./ja')
})

async function cold() {
  vi.resetModules()

  const bundled = await import('./bundled')
  const registry = await import('./registry')

  return { bundled, registry }
}

describe('lazy bundled locales', () => {
  it('ships English eagerly and every other language unloaded', async () => {
    const { bundled } = await cold()

    expect(bundled.isBundleLoaded('en')).toBe(true)

    for (const id of bundled.BUNDLED_LOCALES.filter(id => id !== 'en')) {
      expect(bundled.isBundleLoaded(id)).toBe(false)
    }
  })

  it('resolves an unloaded language to English, then re-resolves when its chunk lands', async () => {
    const { bundled, registry } = await cold()
    const before = registry.$appLocaleVersion.get()

    const fallback = registry.resolveTranslations('ja')

    expect(fallback.common.save).toBe(registry.resolveTranslations('en').common.save)

    await bundled.loadBundle('ja')

    expect(registry.$appLocaleVersion.get()).toBeGreaterThan(before)
    expect(registry.resolveTranslations('ja').common.save).not.toBe(fallback.common.save)
  })

  it('shares one request between concurrent callers', async () => {
    const { bundled } = await cold()

    const first = bundled.loadBundle('de')
    const second = bundled.loadBundle('de')

    expect(second).toBe(first)

    await first

    expect(bundled.isBundleLoaded('de')).toBe(true)
    await expect(bundled.loadBundle('de')).resolves.toBeUndefined()
  })

  it('forgets a failed fetch so the next call retries instead of pinning English', async () => {
    vi.resetModules()
    vi.doMock('./ja', () => {
      throw new Error('chunk 404')
    })

    const bundled = await import('./bundled')

    await expect(bundled.loadBundle('ja')).rejects.toBeInstanceOf(Error)
    expect(bundled.isBundleLoaded('ja')).toBe(false)

    // Same module instance: the chunk is reachable again (a deploy finished).
    vi.doUnmock('./ja')

    await expect(bundled.loadBundle('ja')).resolves.toBeUndefined()
    expect(bundled.isBundleLoaded('ja')).toBe(true)
  })
})
