/**
 * The bundled-locale loader — what production code uses instead of the eager
 * `TRANSLATIONS` map in `./catalog`.
 *
 * English is the default and the fallback for every other language, so it is
 * statically imported. The other eight bundles are ~220–290 KB of source each
 * (≈2 MB together); a given user reads exactly one of them, so each is its own
 * dynamic chunk fetched only when that language is actually selected.
 *
 * `./catalog` (the eager map) is for tests and tooling that need every bundle
 * at once. Importing it from app code would drag all nine back into the entry
 * chunk — keep production imports on this module.
 */

import { en } from './en'
import type { BundledLocale, Translations } from './types'

/** Picker order — `LOCALE_OPTIONS` and the registry tests rely on it. */
export const BUNDLED_LOCALES: readonly BundledLocale[] = ['en', 'zh', 'zh-hant', 'ja', 'ar', 'ru', 'fr', 'de', 'es']

const LOADERS: Record<Exclude<BundledLocale, 'en'>, () => Promise<Translations>> = {
  ar: () => import('./ar').then(m => m.ar),
  de: () => import('./de').then(m => m.de),
  es: () => import('./es').then(m => m.es),
  fr: () => import('./fr').then(m => m.fr),
  ja: () => import('./ja').then(m => m.ja),
  ru: () => import('./ru').then(m => m.ru),
  zh: () => import('./zh').then(m => m.zh),
  'zh-hant': () => import('./zh-hant').then(m => m.zhHant)
}

const loaded = new Map<BundledLocale, Translations>([['en', en]])
const inflight = new Map<BundledLocale, Promise<void>>()
const listeners = new Set<(locale: BundledLocale) => void>()

export function isBundledLocale(value: unknown): value is BundledLocale {
  return typeof value === 'string' && (BUNDLED_LOCALES as readonly string[]).includes(value)
}

/** The bundle if it is already in memory, else `undefined` — never loads. */
export function loadedBundle(id: BundledLocale): Translations | undefined {
  return loaded.get(id)
}

export function isBundleLoaded(id: unknown): boolean {
  return isBundledLocale(id) && loaded.has(id)
}

/** Subscribe to "a bundle just landed" (the registry re-resolves on it). */
export function onBundleLoaded(listener: (locale: BundledLocale) => void): () => void {
  listeners.add(listener)

  return () => listeners.delete(listener)
}

/** Register an already-evaluated bundle (tests prime every locale up front). */
export function primeBundle(id: BundledLocale, translations: Translations): void {
  loaded.set(id, translations)
}

/**
 * Fetch a bundle. Concurrent callers share one request; a failed request is
 * forgotten so the next call retries (a chunk can 404 for a moment after a
 * deploy — that must not pin the user on English forever).
 */
export function loadBundle(id: BundledLocale): Promise<void> {
  if (loaded.has(id)) {
    return Promise.resolve()
  }

  const pending = inflight.get(id)

  if (pending) {
    return pending
  }

  const load = LOADERS[id as Exclude<BundledLocale, 'en'>]()
    .then(translations => {
      loaded.set(id, translations)
      inflight.delete(id)
      listeners.forEach(listener => listener(id))
    })
    .catch((error: unknown) => {
      inflight.delete(id)

      throw error
    })

  inflight.set(id, load)

  return load
}
