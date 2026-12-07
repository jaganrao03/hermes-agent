/**
 * Narrow-viewport edge overlays — the tree's take on the app's hover-reveal
 * collapse. Collapsible panes leave the grid below the sidebar-collapse
 * breakpoint; an edge strip (hover) or PANE_TOGGLE_REVEAL_EVENT (⌘B / ⌘G /
 * titlebar toggles route here on narrow) slides the pane OVER the layout
 * instead of squeezing it. Event reveals pin; hover reveals follow the mouse.
 */

import { useStore } from '@nanostores/react'
import { type MouseEventHandler, useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { useTitlebarHeight } from '@/app/shell/use-touch-titlebar'
import { PaneTab, PaneTabLabel, PaneTabStrip } from '@/components/ui/pane-tab'
import { usePaneTabKeyboard } from '@/components/ui/pane-tab-keyboard'
import { ContribBoundary, ContribRender } from '@/contrib/react/boundary'
import { useContributions } from '@/contrib/react/use-contributions'
import type { Contribution } from '@/contrib/types'
import { bindDrawerDragTarget } from '@/lib/drawer-drag'
import { ESCAPE_PRIORITY, isTopEscapeLayer, pushEscapeLayer } from '@/lib/escape-layers'
import { hostHas } from '@/lib/host-capabilities'
import { cn } from '@/lib/utils'
import { $chatOnboardingSolo } from '@/store/onboarding-intro'
import { $paneStates } from '@/store/panes'

import { PANE_TOGGLE_REVEAL_EVENT } from '../..'
import { useWindowControlsOverlap } from '../../geometry'
import { $narrowOverlayPaneIds } from '../../narrow-overlay-state'
import { NO_PANE_GROUP } from '../../pane-visibility'
import { allPaneIds, findGroupOfPane, type LayoutNode } from '../model'
import { $hiddenTreePanes, $layoutTree, $narrowViewport, revealTreePane } from '../store'

import { KeepAlivePaneSlot, useStablePaneHosts } from './keep-alive-panes'
import { fixedTrackSize, paneChrome, type TrackContext } from './track-model'

/** The width a revealed narrow overlay sizes itself to: the SAME resolution
 *  the pane's zone uses while docked — declared max() refined by the live
 *  widthOverride of the zone's shown panes (fixedTrackSize) — so the overlay
 *  and the docked zone can never disagree. Falls back to the pane's declared
 *  `data.width` (then 18rem) when no zone claims the pane. Pure, so the
 *  regression test asserts the resolution itself (jsdom's CSSOM drops the
 *  `min()` wrapper from style.width, hiding the rendered result).
 *
 *  The docked track is a poor lower bound once a side is collapsed: the rail
 *  width (28px) is a perfectly valid track for a collapsed column, and every
 *  reveal inherited it, opening a hairline drawer that read as "the sidebar
 *  does not open". A floating drawer must stay readable whatever the rail
 *  under it became, so the result never resolves below NARROW_OVERLAY_MIN_PX
 *  (still capped by the 85vw the caller applies). */
export const NARROW_OVERLAY_MIN_PX = 200

export function narrowOverlayWidth(ctx: TrackContext, tree: LayoutNode | null, revealed: Contribution): string {
  const docked = tree
    ? (() => {
        const zone = findGroupOfPane(tree, revealed.id)

        return (zone ? fixedTrackSize(zone, 'row', ctx) : null) ?? paneChrome(revealed).width ?? '18rem'
      })()
    : (paneChrome(revealed).width ?? '18rem')

  return `max(${NARROW_OVERLAY_MIN_PX}px, ${docked})`
}

/** Which edge a collapsible pane leaves the grid through. */
const paneSide = (c: Contribution) => (paneChrome(c).placement === 'left' ? 'left' : 'right')

// Touch reveal. A finger has no hover (the edge strip below answers
// onMouseEnter only) and no ⌘B, so without this a phone cannot open the overlay
// by gesture at all. A swipe that STARTS in the first 64px of either edge
// reveals that side's first collapsible, pinned — the same pane the titlebar's
// Sessions button opens. Only a horizontal drag counts, so the session list's
// own vertical scrolling is never stolen; a tap needs the 12px strip itself.
//
// 64px deliberately reaches past the region Android reserves for its own back
// gesture: a touch that begins on the OS strip never reaches the page at all,
// so the usable lane must start just outside it. The strip is also the
// generous landing target for a tap, and the labelled Sessions toolbar button
// remains the no-gesture path.
const EDGE_SWIPE_START_PX = 64
const EDGE_SWIPE_STRIP_PX = 12
const EDGE_SWIPE_DISTANCE_PX = 48
const EDGE_SWIPE_TAP_MS = 300
const EDGE_SWIPE_TAP_SLOP_PX = 8

/** Chrome that owns its own tap. A touch starting on one must not be claimed by
 *  the edge lane: `preventDefault()` on touchstart cancels the synthetic click
 *  the control needs. */
const TAP_OWNER_SELECTOR = [
  'a',
  'button',
  'input',
  'label',
  'select',
  'summary',
  'textarea',
  '[contenteditable="true"]',
  '[role="button"]',
  '[role="checkbox"]',
  '[role="link"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[role="switch"]',
  '[role="tab"]',
  '[data-slot="composer-root"]'
].join(',')

const ownsTap = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest(TAP_OWNER_SELECTOR) !== null

export function NarrowOverlays() {
  const titlebarHeight = useTitlebarHeight()
  const narrow = useStore($narrowViewport)
  const solo = useStore($chatOnboardingSolo)
  const tree = useStore($layoutTree)
  const panes = useContributions('panes')
  const paneStates = useStore($paneStates)
  const stableHosts = useStablePaneHosts()
  const hiddenPanes = useStore($hiddenTreePanes)
  const [reveal, setReveal] = useState<{ id: string; pinned: boolean } | null>(null)

  // The revealed overlay spans the full viewport height (inset-y-0 below), so
  // its tab strip starts at the top edge — under the native window controls
  // (macOS traffic lights) when the sidebar is on the left. Reserve their rect
  // the same way a docked zone does (TreeGroup's wcOverlap -> paddingTop plus
  // an absolute drag-region spacer so the band stays a window-drag target).
  const overlayRef = useRef<HTMLDivElement | null>(null)
  const outsidePress = useRef<{ id: number; x: number; y: number } | null>(null)
  const wcOverlap = useWindowControlsOverlap(overlayRef, reveal !== null)

  // The phone drawer's drag progress is written to this element (lib/drawer-drag), not to :root.
  // A ref callback binds it the moment it attaches — before first paint — so a drawer mounted
  // mid-gesture starts under the thumb; the other hooks keep reading `overlayRef`.
  const unbindDrag = useRef<() => void>(() => {})

  const attachOverlay = useCallback((el: HTMLDivElement | null) => {
    overlayRef.current = el
    unbindDrag.current()
    unbindDrag.current = bindDrawerDragTarget(el)
  }, [])

  const onMouseLeave = useCallback<MouseEventHandler<HTMLDivElement>>(event => {
    // The overlay's chrome and its stable guest are DOM siblings, but one
    // hover boundary. Crossing between them must not dismiss an unpinned pane.
    const next = event.relatedTarget

    if (next instanceof Element && next.closest('[data-narrow-overlay], [data-pane-overlay]')) {
      return
    }

    setReveal(current => (current?.pinned ? current : null))
  }, [])

  // Own an Escape layer only while something is revealed, so Escape closes the
  // overlay only when it's the top layer (never under a dialog / edit mode).
  const revealActive = reveal !== null
  useEffect(() => (revealActive ? pushEscapeLayer(ESCAPE_PRIORITY.narrowOverlay) : undefined), [revealActive])

  const inTree = useMemo(() => new Set(tree ? allPaneIds(tree) : []), [tree])

  const collapsibles = useMemo(
    // Solo adopts sidebar panes without their surrounding sidebar chrome.
    // Suppress every reveal path while those panes are intentionally hidden.
    () => (solo ? [] : panes.filter(p => paneChrome(p).collapsible && inTree.has(p.id) && !hiddenPanes.has(p.id))),
    [solo, panes, inTree, hiddenPanes]
  )

  const collapsiblesRef = useRef(collapsibles)
  collapsiblesRef.current = collapsibles

  // The registry, unfiltered: a reveal must be able to recover a pane the tree
  // lost or the user hid, which `collapsibles` deliberately excludes.
  const panesRef = useRef(panes)
  panesRef.current = panes

  useEffect(() => {
    const active = narrow && !solo && reveal ? collapsibles.find(p => p.id === reveal.id) : undefined
    const zone = active && tree ? findGroupOfPane(tree, active.id) : null
    const visible = active ? collapsibles.filter(p => (zone ? zone.panes.includes(p.id) : p.id === active.id)) : []
    $narrowOverlayPaneIds.set(new Set(visible.flatMap(p => [p.id, ...(paneChrome(p).revealAliases ?? [])])))

    return () => $narrowOverlayPaneIds.set(new Set())
  }, [narrow, solo, reveal, collapsibles, tree])

  // ⌘B / ⌘G's narrow branch dispatches the app's toggle-reveal event with the
  // REAL pane id — accept those via each contribution's revealAliases.
  useEffect(() => {
    if (!narrow || solo) {
      setReveal(null)

      return
    }

    const onToggle = (event: Event) => {
      const detail = (event as CustomEvent<{ id?: string; mode?: 'close' | 'open' | 'toggle' }>).detail
      const id = detail?.id

      if (!id) {
        return
      }

      const match = collapsiblesRef.current.find(p => p.id === id || paneChrome(p).revealAliases?.includes(id))

      if (!match) {
        // A phone has no zone menu and no ⌘B: if the span is hidden, or a saved
        // layout dropped it, the swipe and the titlebar's labelled Sessions
        // button are the ONLY ways back. Returning here left both inert, so the
        // sessions sidebar could never appear again on that device. An explicit
        // open/toggle recovers the pane; a close still has nothing to close.
        const lost =
          (detail?.mode ?? 'toggle') === 'close'
            ? undefined
            : panesRef.current.find(p => paneChrome(p).collapsible && (p.id === id || paneChrome(p).revealAliases?.includes(id)))

        if (!lost) {
          return
        }

        revealTreePane(lost.id)
        setReveal({ id: lost.id, pinned: true })

        return
      }

      // `open`/`close` are explicit intents (programmatic reveal, titlebar show);
      // `toggle` (default) is the ⌘B/⌘G flip.
      const mode = detail?.mode ?? 'toggle'
      setReveal(current => {
        if (mode === 'open') {
          return { id: match.id, pinned: true }
        }

        if (mode === 'close') {
          // The browser host's titlebar Hide names the zone (its alias) while a
          // zone mate may be showing; native close names one pane, as on main.
          const currentTree = $layoutTree.get()
          const targetZone = currentTree && hostHas('narrowOverlayChrome') ? findGroupOfPane(currentTree, match.id) : null

          return current && (current.id === match.id || targetZone?.panes.includes(current.id)) ? null : current
        }

        return current?.id === match.id && current.pinned ? null : { id: match.id, pinned: true }
      })
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || !isTopEscapeLayer(ESCAPE_PRIORITY.narrowOverlay)) {
        return
      }

      event.preventDefault()
      setReveal(null)
    }

    window.addEventListener(PANE_TOGGLE_REVEAL_EVENT, onToggle)
    window.addEventListener('keydown', onKeyDown)

    return () => {
      window.removeEventListener(PANE_TOGGLE_REVEAL_EVENT, onToggle)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [narrow, solo])

  const sideOf = paneSide
  const revealed = reveal ? collapsibles.find(p => p.id === reveal.id) : undefined
  const sides = [...new Set(collapsibles.map(sideOf))]

  // See EDGE_SWIPE_* above: on touch, the strip never fires its mouseenter, so
  // the gesture is the only reveal a phone has. Registered on document in the
  // capture phase so a pane's own pointer handlers (session drag, composer)
  // cannot swallow the start of the swipe.
  useEffect(() => {
    if (!narrow || solo) {
      return
    }

    let start: { id: string; side: 'left' | 'right'; x: number; y: number; t: number } | null = null
    let fired = false

    // Touch events, registered NON-passive: Android Chrome turns a horizontal
    // drag it is allowed to scroll into its history swipe, cancelling the
    // pointer stream (`pointercancel`) before the drawer has moved — which is
    // why the pointer path alone verified in a desktop-browser test but did
    // nothing on a real phone. `preventDefault()` on touchstart in the edge lane
    // takes that gesture away from the browser, so the moves below always
    // arrive. It is scoped to a single finger starting inside the lane; the rest
    // of the page keeps passive scrolling.
    let lane: { id: string; side: 'left' | 'right'; x: number; y: number; t: number } | null = null

    const laneAt = (clientX: number): { id: string; side: 'left' | 'right' } | null => {
      const width = window.innerWidth
      const fromLeft = clientX <= EDGE_SWIPE_START_PX
      const fromRight = width > 0 && clientX >= width - EDGE_SWIPE_START_PX

      if (!fromLeft && !fromRight) {
        return null
      }

      const side: 'left' | 'right' = fromLeft ? 'left' : 'right'
      const first = collapsiblesRef.current.find(p => paneSide(p) === side)

      return first ? { id: first.id, side } : null
    }

    const revealPane = (id: string) => setReveal(current => current ?? { id, pinned: true })

    const onTouchStart = (event: TouchEvent) => {
      lane = null

      if (event.touches.length !== 1) {
        return
      }

      const touch = event.touches[0]
      const target = touch ? laneAt(touch.clientX) : null

      if (!touch || !target) {
        return
      }

      // `preventDefault()` here is what takes the gesture away from Android
      // Chrome — but it also cancels the browser's synthetic click for that
      // touch. The lane overlaps real chrome: the titlebar's labelled Sessions
      // button sits at x 14..101 (inside the 64px lane) and the drawer itself
      // starts at x 0, so claiming every touch there made the one visible
      // no-gesture path dead on a phone: taps on Sessions and on drawer rows
      // did nothing. Interactive targets and the already-open drawer keep their
      // touches; a horizontal drag that starts on one still opens the drawer
      // through the pointer path and the full-surface swipe hook.
      if (ownsTap(event.target) || $narrowOverlayPaneIds.get().size > 0) {
        return
      }

      event.preventDefault()
      lane = { ...target, x: touch.clientX, y: touch.clientY, t: Date.now() }
    }

    const onTouchMove = (event: TouchEvent) => {
      const active = lane
      const touch = event.touches[0]

      if (!active || !touch) {
        return
      }

      const dx = touch.clientX - active.x
      const dy = touch.clientY - active.y

      if (Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > EDGE_SWIPE_TAP_SLOP_PX) {
        lane = null

        return
      }

      if (event.cancelable) {
        event.preventDefault()
      }

      if ((active.side === 'left' ? dx : -dx) >= EDGE_SWIPE_DISTANCE_PX) {
        lane = null
        revealPane(active.id)
      }
    }

    const onTouchEnd = (event: TouchEvent) => {
      const active = lane
      lane = null

      const touch = active ? event.changedTouches[0] : undefined

      if (!active || !touch) {
        return
      }

      const fromEdge = active.side === 'left' ? active.x : window.innerWidth - active.x

      const tap =
        fromEdge <= EDGE_SWIPE_STRIP_PX &&
        Math.hypot(touch.clientX - active.x, touch.clientY - active.y) <= EDGE_SWIPE_TAP_SLOP_PX &&
        Date.now() - active.t <= EDGE_SWIPE_TAP_MS

      if (tap) {
        revealPane(active.id)
      }
    }

    const onTouchCancel = () => {
      lane = null
    }

    const onPointerDown = (event: PointerEvent) => {
      // A mouse has the hover strip; only a finger or pen needs the gesture.
      if (event.pointerType === 'mouse') {
        return
      }

      const width = window.innerWidth
      const fromLeft = event.clientX <= EDGE_SWIPE_START_PX
      const fromRight = width > 0 && event.clientX >= width - EDGE_SWIPE_START_PX

      if (!fromLeft && !fromRight) {
        return
      }

      const side: 'left' | 'right' = fromLeft ? 'left' : 'right'
      const first = collapsiblesRef.current.find(p => paneSide(p) === side)

      if (!first) {
        return
      }

      start = { id: first.id, side, x: event.clientX, y: event.clientY, t: Date.now() }
      fired = false
    }

    const openEdge = () => {
      const id = start?.id

      if (!id) {
        return
      }

      fired = true
      // Never replace a reveal the user already has open.
      setReveal(current => current ?? { id, pinned: true })
    }

    const onPointerMove = (event: PointerEvent) => {
      if (!start || fired) {
        return
      }

      const dx = event.clientX - start.x
      const dy = event.clientY - start.y

      // Vertical intent belongs to the list under the finger, not to the edge.
      if (Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > EDGE_SWIPE_TAP_SLOP_PX) {
        start = null

        return
      }

      if ((start.side === 'left' ? dx : -dx) >= EDGE_SWIPE_DISTANCE_PX) {
        openEdge()
      }
    }

    const onPointerUp = (event: PointerEvent) => {
      if (start && !fired) {
        const dx = event.clientX - start.x
        const dy = event.clientY - start.y
        const towardEdge = start.side === 'left' ? dx : -dx
        const fromEdge = start.side === 'left' ? start.x : window.innerWidth - start.x

        const tap =
          fromEdge <= EDGE_SWIPE_STRIP_PX &&
          Math.hypot(dx, dy) <= EDGE_SWIPE_TAP_SLOP_PX &&
          Date.now() - start.t <= EDGE_SWIPE_TAP_MS

        if (tap || towardEdge >= EDGE_SWIPE_DISTANCE_PX) {
          openEdge()
        }
      }

      start = null
      fired = false
    }

    const onPointerCancel = () => {
      start = null
      fired = false
    }

    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('pointermove', onPointerMove, true)
    document.addEventListener('pointerup', onPointerUp, true)
    document.addEventListener('pointercancel', onPointerCancel, true)
    document.addEventListener('touchstart', onTouchStart, { capture: true, passive: false })
    document.addEventListener('touchmove', onTouchMove, { capture: true, passive: false })
    document.addEventListener('touchend', onTouchEnd, true)
    document.addEventListener('touchcancel', onTouchCancel, true)

    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('pointermove', onPointerMove, true)
      document.removeEventListener('pointerup', onPointerUp, true)
      document.removeEventListener('pointercancel', onPointerCancel, true)
      document.removeEventListener('touchstart', onTouchStart, { capture: true })
      document.removeEventListener('touchmove', onTouchMove, { capture: true })
      document.removeEventListener('touchend', onTouchEnd, true)
      document.removeEventListener('touchcancel', onTouchCancel, true)
    }
  }, [narrow, solo])

  // Size the overlay the way the pane's zone is sized while docked: declared
  // width refined by the user's drag override (fixedTrackSize), so a pane the
  // user narrowed stays narrowed here too — reading only data.width would
  // reset the overlay to the declared size on every reveal.
  const overlayWidth = revealed
    ? narrowOverlayWidth(
        { paneFor: id => panes.find(p => p.id === id), paneGone: () => false, overrides: paneStates },
        tree,
        revealed
      )
    : null

  // The revealed pane's ZONE-mates that also left the grid (the sessions zone
  // stacks SESSIONS | BOTS): the overlay mirrors the zone's tab strip so a
  // pane docked into a collapsed zone stays reachable on narrow viewports —
  // without this, only the zone's first pane ever surfaces again.
  const zonePanes = (() => {
    if (!revealed || !tree) {
      return [revealed].filter((p): p is Contribution => Boolean(p))
    }

    const zone = findGroupOfPane(tree, revealed.id)
    const mates = zone ? zone.panes.map(id => collapsibles.find(p => p.id === id)) : []
    const shown = mates.filter((p): p is Contribution => Boolean(p))

    return shown.length > 0 ? shown : [revealed]
  })()

  const tabKeyboardProps = usePaneTabKeyboard(zonePanes.map(pane => pane.id), revealed?.id ?? '', overlayRef)

  if (!narrow || solo || collapsibles.length === 0) {
    return null
  }

  return (
    <>
      {/* A touch screen has no hover to leave the overlay by, so the browser
          host closes it on a tap outside. Native Desktop lets that click reach
          the app and keeps the overlay until Escape, the toggle or hover-out. */}
      {revealed && hostHas('tapOutsideDismiss') && (
        <div
          aria-hidden="true"
          className="absolute inset-0 z-30"
          data-narrow-overlay-backdrop=""
          onPointerCancel={() => {
            outsidePress.current = null
          }}
          onPointerDown={event => {
            if (event.button === 0 && isTopEscapeLayer(ESCAPE_PRIORITY.narrowOverlay)) {
              // Dismissal must not focus the transcript or input underneath.
              event.preventDefault()
              outsidePress.current = { id: event.pointerId, x: event.clientX, y: event.clientY }
            }
          }}
          onPointerLeave={() => {
            outsidePress.current = null
          }}
          onPointerMove={event => {
            const press = outsidePress.current

            if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 8) {
              outsidePress.current = null
            }
          }}
          onPointerUp={event => {
            const press = outsidePress.current
            outsidePress.current = null

            if (press?.id === event.pointerId && isTopEscapeLayer(ESCAPE_PRIORITY.narrowOverlay)) {
              event.preventDefault()
              setReveal(null)
            }
          }}
        />
      )}
      {/* Hover-intent strips on each edge that has a collapsed pane. The wider
          touch target is also the no-gesture tap landing (see EDGE_SWIPE_*). */}
      {sides.map(side => (
        <div
          className={cn(
            'absolute inset-y-0 z-30 w-3 touch-none',
            side === 'left' ? 'left-0' : 'right-0'
          )}
          data-edge-swipe-strip={side}
          key={side}
          onMouseEnter={() => {
            const first = collapsibles.find(p => sideOf(p) === side)

            if (first) {
              setReveal(current => (current?.pinned ? current : { id: first.id, pinned: false }))
            }
          }}
        />
      ))}

      {revealed && (
        <div
          className={cn(
            'absolute inset-y-0 z-40 flex flex-col overflow-hidden bg-(--ui-sidebar-surface-background) shadow-2xl',
            sideOf(revealed) === 'left'
              ? 'left-0 border-r border-(--ui-stroke-secondary)'
              : 'right-0 border-l border-(--ui-stroke-secondary)'
          )}
          // Floats OVER the layout, so under glass its surface must mask the
          // panes beneath it — a see-through overlay reads as text bleeding
          // through text. Contract: `[data-glass-opaque]` in styles.css.
          data-glass-opaque=""
          data-narrow-overlay={revealed.id}
          // Which edge it hangs from. The drag gesture publishes its progress
          // as `--drawer-drag`, and styles.css picks the matching direction.
          data-narrow-overlay-side={sideOf(revealed) === 'left' ? 'left' : 'right'}
          onMouseLeave={onMouseLeave}
          ref={attachOverlay}
          // Match the pane's docked width (sessions ~237px, files its rail
          // width) instead of a fat fixed 20rem — capped for tiny screens.
          // paddingTop keeps the tab strip below the native window controls
          // (macOS traffic lights); the spacer above keeps that band
          // draggable, mirroring TreeGroup's reservation.
          style={{
            paddingTop: hostHas('narrowOverlayChrome')
              ? titlebarHeight
              : wcOverlap
                ? wcOverlap.y + wcOverlap.height
                : undefined,
            width: `min(${overlayWidth}, 85vw)`
          }}
        >
          {wcOverlap && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute z-10 [-webkit-app-region:drag]"
              style={{ height: wcOverlap.height, left: wcOverlap.x, top: wcOverlap.y, width: wcOverlap.width }}
            />
          )}
          {/* Zone-mates share the overlay through the zone's own tab strip
              (SESSIONS | BOTS) — a lone pane keeps the stripless form. */}
          {zonePanes.length > 1 && (
            <PaneTabStrip>
              {zonePanes.map(pane => (
                <PaneTab
                  {...tabKeyboardProps(pane.id)}
                  active={pane.id === revealed.id}
                  aria-selected={pane.id === revealed.id}
                  data-narrow-overlay-tab={pane.id}
                  key={pane.id}
                  onActivate={() => setReveal(current => ({ id: pane.id, pinned: current?.pinned ?? false }))}
                  onPointerDown={event => {
                    if (event.button === 0) {
                      event.preventDefault()
                      setReveal(current => ({ id: pane.id, pinned: current?.pinned ?? false }))
                    }
                  }}
                  role="tab"
                >
                  <PaneTabLabel>{pane.title ?? pane.id}</PaneTabLabel>
                </PaneTab>
              ))}
            </PaneTabStrip>
          )}
          {stableHosts && paneChrome(revealed).lifecycleKeepAlive ? (
            <div className="relative min-h-0 min-w-0 flex-1">
              <KeepAlivePaneSlot
                groupId={(tree && findGroupOfPane(tree, revealed.id)?.id) || NO_PANE_GROUP}
                headerVisible={zonePanes.length > 1}
                onMouseLeave={onMouseLeave}
                overlay
                paneId={revealed.id}
                visible
              />
            </div>
          ) : (
            <ContribBoundary id={revealed.id}>
              {revealed.render && <ContribRender render={revealed.render} />}
            </ContribBoundary>
          )}
        </div>
      )}
    </>
  )
}
