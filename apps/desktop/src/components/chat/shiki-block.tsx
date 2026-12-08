'use client'

/**
 * Chat code blocks use the same lazy grammar chunks as diffs. The LRU
 * and viewport gate stay outside the shared engine.
 *
 * Unlike the previous pass-through of `react-shiki`'s component, this module
 * is cache-aware: highlighted output is stored in a module-level LRU cache
 * keyed by (theme scope, language, code), so a REMOUNT of an unchanged code
 * block (the warm-session-switch path of #95595) paints the cached HTML
 * synchronously and never re-tokenizes. Only cache misses run shiki, and
 * misses are debounced so a streaming block settles before the heavy work
 * starts.
 */
import { useEffect, useMemo, useState } from 'react'

import { highlightScope, SHIKI_NO_COLOR_REPLACEMENTS, SHIKI_THEME } from '@/components/chat/shiki-config'
import { BUNDLED_THEMES, getHighlighterFor, resolveLanguage } from '@/components/chat/shiki-engine'
import { highlightCache, highlightCacheKey } from '@/components/chat/shiki-highlight-cache'

import { PlainShiki } from './shiki-plain'

/** Same debounce react-shiki's `delay` used to throttle highlight work with. */
const HIGHLIGHT_DELAY_MS = 120

export interface CachedShikiBlockProps {
  language: string
  code: string
  /** Theme override; defaults to the shared SHIKI_THEME. */
  theme?: { dark: string; light: string }
  /** Color replacements; defaults to none (the chat passes its own). */
  colorReplacements?: Record<string, Record<string, string>>
}

async function highlightToHtml(
  language: string,
  code: string,
  theme: { dark: string; light: string },
  colorReplacements: Record<string, Record<string, string>>
): Promise<string> {
  const lang = resolveLanguage(language)

  if (lang === 'text') {
    return plainTextHtml(code)
  }

  const highlighter = await getHighlighterFor(lang)
  const themes = BUNDLED_THEMES.has(theme.dark) && BUNDLED_THEMES.has(theme.light) ? theme : SHIKI_THEME

  return highlighter.codeToHtml(code, {
    lang,
    themes,
    defaultColor: 'light-dark()',
    colorReplacements
  })
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** Never let a highlight failure blank a block — degrade to escaped plain text. */
function plainTextHtml(code: string): string {
  return `<pre class="shiki" style="background-color:transparent;margin:0"><code>${escapeHtml(code)}</code></pre>`
}

export default function CachedShikiBlock({ language, code, theme, colorReplacements }: CachedShikiBlockProps) {
  const themeConfig = theme ?? SHIKI_THEME
  const replacements = colorReplacements ?? SHIKI_NO_COLOR_REPLACEMENTS

  const cacheKey = useMemo(
    () => highlightCacheKey(highlightScope(themeConfig, replacements), language, code),
    [language, code, replacements, themeConfig]
  )

  const [html, setHtml] = useState<string | null>(() => highlightCache.get(cacheKey) ?? null)

  useEffect(() => {
    let cancelled = false

    // Cache hit — no highlighter work at all. This is the warm-switch path:
    // the previous visit already rendered this block, so paint it again.
    const cached = highlightCache.get(cacheKey)

    if (cached !== undefined) {
      setHtml(cached)

      return
    }

    const timer = window.setTimeout(() => {
      highlightToHtml(language, code, themeConfig, replacements)
        .then(result => {
          if (cancelled) {
            return
          }

          highlightCache.set(cacheKey, result)
          setHtml(result)
        })
        .catch(error => {
          if (cancelled) {
            return
          }

          console.error('shiki highlight failed; rendering plain code', error)
          setHtml(plainTextHtml(code))
        })
    }, HIGHLIGHT_DELAY_MS)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [cacheKey, code, language, replacements, themeConfig])

  if (html === null) {
    // Keep the same pre/code geometry during the debounce. An empty render
    // collapses every cold code card, then shifts the transcript when color
    // arrives. React escapes the payload; only highlighting uses cached HTML.
    return <PlainShiki code={code} />
  }

  return <div className="rs-root not-prose" dangerouslySetInnerHTML={{ __html: html }} data-testid="shiki-container" />
}
