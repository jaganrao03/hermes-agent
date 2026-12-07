import { useCallback, useEffect, useRef } from 'react'

import { Codicon } from '@/components/ui/codicon'
import { GlyphSpinner } from '@/components/ui/glyph-spinner'
import { Tip } from '@/components/ui/tooltip'
import { useI18n } from '@/i18n'

interface SidebarLoadMoreRowProps {
  step: number
  onClick: () => void
  loading?: boolean
  /** Fetch the next page as soon as this row scrolls into view. A phone drawer is
   *  the case that needs it: the ellipsis sits at the bottom of a narrow overlay,
   *  so tapping it once per page would be the only way to reach the oldest
   *  sessions. Opt-in per list, because the command center renders the same row
   *  over a table where a surprise fetch mid-scroll would be noise. */
  auto?: boolean
}

// Compact "load more" affordance shared by recents, messaging, and cron. Kept
// intentionally identical to workspace "show more" controls (ellipsis button)
// so pagination reads as one interaction everywhere. It hangs off the list
// instead of sitting in a row, so it repeats the row's trailing inset
// (SidebarRowShell's `pr-2`) to stay on the edge the rows stop at.
export function SidebarLoadMoreRow({ step, onClick, loading = false, auto = false }: SidebarLoadMoreRowProps) {
  const { t } = useI18n()
  const label = loading ? t.sidebar.loading : step > 0 ? t.sidebar.loadCount(step) : t.sidebar.loadMore
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  // Both refs are written only from the observer callback, never from the effect
  // body: mirroring `loading` into a ref would lag a render behind the prop.
  // `firedRef` tracks a request already made for the current visit into view;
  // `intersectingRef` remembers whether that visit has ended, so one arrival can
  // only ever request one page.
  const firedRef = useRef(false)
  const intersectingRef = useRef(false)

  const onIntersect = useCallback(
    (entries: IntersectionObserverEntry[]) => {
      const entry = entries[entries.length - 1]
      const nowIntersecting = Boolean(entry?.isIntersecting)
      const entered = nowIntersecting && !intersectingRef.current
      intersectingRef.current = nowIntersecting

      if (!nowIntersecting) {
        // Scrolled away: the next arrival may page again.
        firedRef.current = false

        return
      }

      if (!entered || firedRef.current || loading) {
        return
      }

      firedRef.current = true
      onClick()
    },
    [loading, onClick]
  )

  useEffect(() => {
    if (!auto) {
      return
    }

    const element = buttonRef.current

    if (!element || typeof IntersectionObserver === 'undefined') {
      return
    }

    const observer = new IntersectionObserver(onIntersect, {
      // Generous margin: the fetch is already in flight by the time the thumb
      // reaches the end of the list, instead of starting there.
      rootMargin: '240px 0px'
    })

    observer.observe(element)

    return () => observer.disconnect()
  }, [auto, onIntersect])

  return (
    <Tip label={label}>
      <button
        aria-label={label}
        className="mr-2 ml-auto grid size-5 place-items-center rounded-sm bg-transparent text-(--ui-text-tertiary) transition-colors hover:bg-(--ui-control-hover-background) hover:text-foreground disabled:cursor-default disabled:opacity-60 disabled:hover:bg-transparent disabled:hover:text-(--ui-text-tertiary)"
        disabled={loading}
        onClick={onClick}
        ref={buttonRef}
        type="button"
      >
        {loading ? (
          <GlyphSpinner ariaLabel={label} className="text-[0.75rem]" />
        ) : (
          <Codicon name="ellipsis" size="0.75rem" />
        )}
      </button>
    </Tip>
  )
}
