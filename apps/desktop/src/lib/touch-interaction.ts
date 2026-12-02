import { atom } from 'nanostores'

import { matchesQuery } from '@/hooks/use-media-query'
import { isBrowserHostedDesktop } from '@/lib/platform'

export const TOUCH_POINTER_QUERY = '(hover: none), (pointer: coarse)'
export const TOUCH_CAPABILITY_QUERY = '(any-pointer: coarse)'

// One listener shared by every transcript bubble instead of a media-query hook
// per bubble. Guarded like `$narrowViewport`: jsdom and node test envs have no
// `matchMedia`.
const touchPointerQuery = typeof window !== 'undefined' ? window.matchMedia?.(TOUCH_POINTER_QUERY) : undefined
const touchCapabilityQuery = typeof window !== 'undefined' ? window.matchMedia?.(TOUCH_CAPABILITY_QUERY) : undefined

// A media query can report a fine pointer when a phone browser is in "Desktop
// site" mode. The touch-point capability survives that override, so it is the
// fallback that keeps a real phone on the touch layout.
const hasTouchPoints = typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0

const isTouchSurface = () =>
  Boolean(touchPointerQuery?.matches || touchCapabilityQuery?.matches || hasTouchPoints)

/** The browser-hosted Desktop's touch layout: a coarse-pointer / no-hover surface, the same query
 * the touch CSS keys on. Native Desktop keeps its hover layout on any pointer. */
export const $touchPointer = atom(isBrowserHostedDesktop() && isTouchSurface())

const syncTouchPointer = () => $touchPointer.set(isBrowserHostedDesktop() && isTouchSurface())
touchPointerQuery?.addEventListener('change', syncTouchPointer)
touchCapabilityQuery?.addEventListener('change', syncTouchPointer)

const BROWSER_OWNED_TOUCH_TARGET =
  '[data-slot="aui_user-message-root"], [data-slot="aui_assistant-message-content"], [data-slot="aui_system-message-root"], [data-selectable-text="true"], input, textarea, [contenteditable]:not([contenteditable="false"]), a[href], img, video, audio'

/** A browser-host touch on text, editables, links or media: its long-press
 * belongs to the browser/OS (selection, paste, link and media callouts),
 * including the interval before selection handles exist. */
export function isBrowserOwnedTouch(event: Event): boolean {
  const element = event.target instanceof Element ? event.target : null

  return Boolean(isBrowserHostedDesktop() && element?.closest(BROWSER_OWNED_TOUCH_TARGET) && isTouchInteraction(event))
}

/** Context-menu/double-click events are not PointerEvents in every browser.
 * Prefer actual input evidence, then WebKit's coarse-pointer capability.
 * Touch handling is the browser-hosted Desktop's: native Desktop treats every
 * pointer, a touchscreen's included, as it always has. */
export function isTouchInteraction(event?: Event): boolean {
  if (!isBrowserHostedDesktop()) {
    return false
  }

  const input = event as
    (Event & { pointerType?: string; sourceCapabilities?: { firesTouchEvents?: boolean } }) | undefined

  if (input?.pointerType) {
    return input.pointerType === 'touch' || input.pointerType === 'pen'
  }

  if (input?.sourceCapabilities) {
    return input.sourceCapabilities.firesTouchEvents === true
  }

  return matchesQuery(TOUCH_POINTER_QUERY)
}
