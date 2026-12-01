import { ar } from './ar'
import { BUNDLED_LOCALES, isBundledLocale, primeBundle } from './bundled'
import { de } from './de'
import { en } from './en'
import { es } from './es'
import { fr } from './fr'
import { ja } from './ja'
import { ru } from './ru'
import type { BundledLocale, Translations } from './types'
import { zh } from './zh'
import { zhHant } from './zh-hant'

/**
 * EVERY bundled catalog, evaluated eagerly. For tests and tooling that read
 * more than one language at once. App code must NOT import this — it pulls
 * ~2 MB of locale source into the entry chunk; use `./bundled` (lazy) and
 * `resolveTranslations()` from `./registry` instead.
 *
 * Importing it also primes the lazy loader, so `resolveTranslations('ja')` is
 * synchronous in any test that touched this module.
 */
export const TRANSLATIONS: Record<BundledLocale, Translations> = {
  en,
  zh,
  'zh-hant': zhHant,
  ja,
  ar,
  ru,
  fr,
  de,
  es
}

for (const id of BUNDLED_LOCALES) {
  primeBundle(id, TRANSLATIONS[id])
}

export { BUNDLED_LOCALES, isBundledLocale }
