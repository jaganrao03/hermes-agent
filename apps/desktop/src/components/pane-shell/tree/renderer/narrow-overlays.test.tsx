import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { PANE_TOGGLE_REVEAL_EVENT } from '@/components/pane-shell'
import { $narrowOverlayPaneIds } from '@/components/pane-shell/narrow-overlay-state'
import { registry } from '@/contrib/registry'
import { publishDrawerDrag, releaseDrawerDrag } from '@/lib/drawer-drag'
import { $paneStates, setPaneWidthOverride } from '@/store/panes'
import { $connection } from '@/store/session'
import { stubResizeObserver } from '@/test/jsdom'

import { group, split } from '../model'
import { $hiddenTreePanes, $layoutTree, $narrowViewport, declareDefaultTree } from '../store'

import { NarrowOverlays, narrowOverlayWidth } from './narrow-overlays'

// Ground truth for "the Bots tab is still visible when the sessions sidebar
// collapses on a narrow window". A collapsible pane DOCKED into the sessions
// zone (SESSIONS | BOTS) must leave the grid with the zone, and the narrow
// edge overlay must mirror the zone's tab strip so the docked pane stays
// reachable — not just the zone's first pane.

beforeAll(() => {
  stubResizeObserver()
})

const disposers: (() => void)[] = []

const registerPane = (id: string, title: string, data: Record<string, unknown>, body: string) => {
  disposers.push(
    registry.register({
      area: 'panes',
      data,
      id,
      render: () => <div data-testid={`${id}-body`}>{body}</div>,
      title
    })
  )
}

beforeEach(() => {
  window.localStorage.clear()
  $hiddenTreePanes.set(new Set())

  registerPane(
    'sessions',
    'sessions',
    { collapsible: true, placement: 'left', width: '237px', revealAliases: ['chat-sidebar'] },
    'session rows'
  )
  registerPane('bots', 'Bots', { collapsible: true, placement: 'left', width: '260px' }, 'bot roster')
  registerPane('workspace', 'workspace', { placement: 'main', uncloseable: true }, 'chat')

  declareDefaultTree(split('row', [group(['sessions', 'bots']), group(['workspace'])]))
  $narrowViewport.set(true)
})

afterEach(() => {
  cleanup()
  $narrowViewport.set(false)
  $layoutTree.set(null)
  $connection.set(null)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  delete window.document.documentElement.dataset.hermesDesktopHost
  delete (window as unknown as { hermesDesktop?: unknown }).hermesDesktop
  disposers.splice(0).forEach(dispose => dispose())
})

const revealPane = (id: string) => {
  act(() => {
    window.dispatchEvent(new CustomEvent(PANE_TOGGLE_REVEAL_EVENT, { detail: { id, mode: 'open' } }))
  })
}

const overlayTab = (paneId: string) => document.querySelector<HTMLElement>(`[data-narrow-overlay-tab="${paneId}"]`)

// The page the browser-hosted Desktop serves (its bridge writes this marker).
const asBrowserHost = () => {
  window.document.documentElement.dataset.hermesDesktopHost = 'browser'
}

// Native Desktop: the Electron preload's bridge exists and no browser marker is set.
const asNativeDesktop = () => {
  ;(window as unknown as { hermesDesktop?: unknown }).hermesDesktop = {}
}

describe('narrow overlay drag progress', () => {
  afterEach(() => releaseDrawerDrag())

  // The swipe hook dispatches "open" and publishes progress in one handler; the overlay mounts a render
  // later. Progress now lives on the element (not :root), so it must be applied as the element attaches.
  it('starts under the thumb when it mounts mid-gesture, then follows and releases with the drag', () => {
    asBrowserHost()
    render(<NarrowOverlays />)
    publishDrawerDrag(0.3)
    revealPane('sessions')

    const overlay = globalThis.document.querySelector<HTMLElement>('[data-narrow-overlay="sessions"]')

    expect(overlay?.style.getPropertyValue('--drawer-drag')).toBe('0.300')

    publishDrawerDrag(0.8)
    expect(overlay?.style.getPropertyValue('--drawer-drag')).toBe('0.800')

    releaseDrawerDrag()
    expect(overlay?.style.getPropertyValue('--drawer-drag')).toBe('')
    expect(globalThis.document.documentElement.style.getPropertyValue('--drawer-drag')).toBe('')
  })

  it('stops following the drag once the overlay unmounts', () => {
    asBrowserHost()
    const view = render(<NarrowOverlays />)

    revealPane('sessions')
    expect(globalThis.document.querySelector('[data-narrow-overlay="sessions"]')).not.toBeNull()
    view.unmount()

    expect(() => publishDrawerDrag(0.5)).not.toThrow()
  })
})

describe('narrow overlay in native Desktop', () => {
  // A narrow native window keeps main's overlay: no full-window backdrop, so a
  // click outside a pinned overlay reaches the app under it and the overlay
  // stays open until Escape, the toggle or the edge hover closes it.
  it('puts no outside-click backdrop over the app and keeps a pinned overlay open', () => {
    asNativeDesktop()
    render(<NarrowOverlays />)
    revealPane('sessions')

    expect(globalThis.document.querySelector('[data-narrow-overlay-backdrop]')).toBeNull()
    expect(globalThis.document.querySelector('[data-narrow-overlay="sessions"]')).not.toBeNull()
  })

  // Closing the sessions sidebar (⌘B's setter in a narrow window) closes the
  // overlay only when it shows that pane, as on main; a zone mate it shows
  // instead (Bots) stays open.
  it('closes only the named pane, not the zone mate the overlay shows', () => {
    asNativeDesktop()
    const { queryByTestId } = render(<NarrowOverlays />)
    revealPane('bots')
    act(() =>
      window.dispatchEvent(new CustomEvent(PANE_TOGGLE_REVEAL_EVENT, { detail: { id: 'chat-sidebar', mode: 'close' } }))
    )
    expect(queryByTestId('bots-body')).toBeTruthy()

    act(() => window.dispatchEvent(new CustomEvent(PANE_TOGGLE_REVEAL_EVENT, { detail: { id: 'bots', mode: 'close' } })))
    expect(queryByTestId('bots-body')).toBeNull()
  })
})

describe('narrow overlay of a stacked zone', () => {
  it('dismisses an outside tap while preserving inside controls and cancelled gestures', () => {
    asBrowserHost()
    render(<NarrowOverlays />)
    revealPane('sessions')
    fireEvent.pointerDown(overlayTab('bots')!, { button: 0 })
    expect(overlayTab('bots')?.getAttribute('aria-selected')).toBe('true')

    const backdrop = globalThis.document.querySelector<HTMLElement>('[data-narrow-overlay-backdrop]')!
    expect(backdrop).not.toBeNull()
    fireEvent.pointerDown(backdrop, { pointerId: 1, button: 0, clientX: 300, clientY: 200 })
    fireEvent.pointerCancel(backdrop, { pointerId: 1 })
    fireEvent.pointerUp(backdrop, { pointerId: 1, button: 0, clientX: 300, clientY: 200 })
    expect(overlayTab('bots')).not.toBeNull()

    fireEvent.pointerDown(backdrop, { pointerId: 2, button: 0, clientX: 300, clientY: 200 })
    fireEvent.pointerUp(backdrop, { pointerId: 2, button: 0, clientX: 300, clientY: 200 })
    expect(globalThis.document.querySelector('[data-narrow-overlay]')).toBeNull()
    expect($narrowOverlayPaneIds.get().size).toBe(0)
  })

  it('closes the visible zone mate through the sessions sidebar alias', () => {
    asBrowserHost()
    const { queryByTestId } = render(<NarrowOverlays />)
    revealPane('bots')
    expect(queryByTestId('bots-body')).toBeTruthy()
    act(() =>
      window.dispatchEvent(new CustomEvent(PANE_TOGGLE_REVEAL_EVENT, { detail: { id: 'chat-sidebar', mode: 'close' } }))
    )
    expect(queryByTestId('bots-body')).toBeNull()
    expect($narrowOverlayPaneIds.get().size).toBe(0)
  })
  it('publishes visible zone mates and clears them when Escape closes the overlay', () => {
    const view = render(<NarrowOverlays />)
    expect($narrowOverlayPaneIds.get().size).toBe(0)
    revealPane('sessions')
    expect([...$narrowOverlayPaneIds.get()]).toEqual(expect.arrayContaining(['sessions', 'bots', 'chat-sidebar']))
    fireEvent.keyDown(window, { key: 'Escape' })
    expect($narrowOverlayPaneIds.get().size).toBe(0)
    revealPane('bots')
    view.unmount()
    expect($narrowOverlayPaneIds.get().size).toBe(0)
  })

  it('reserves the browser touch titlebar above overlay tabs', () => {
    window.document.documentElement.dataset.hermesDesktopHost = 'browser'

    const overlayInset = (touch: boolean) => {
      vi.stubGlobal(
        'matchMedia',
        vi.fn().mockReturnValue({ matches: touch, addEventListener: vi.fn(), removeEventListener: vi.fn() })
      )
      const { container, unmount } = render(<NarrowOverlays />)
      revealPane('sessions')
      const inset = parseFloat(container.querySelector<HTMLElement>('[data-narrow-overlay]')!.style.paddingTop)
      unmount()

      return inset
    }

    // The touch titlebar is taller than the pointer one; the tabs clear it.
    expect(overlayInset(true)).toBeGreaterThan(overlayInset(false))
  })
  it('mirrors the zone tab strip so every stacked collapsible stays reachable', () => {
    const { getByTestId, queryByTestId } = render(<NarrowOverlays />)

    revealPane('sessions')

    // Both zone-mates surface as tabs; the revealed pane's body is on screen.
    expect(overlayTab('sessions')).toBeTruthy()
    expect(overlayTab('bots')).toBeTruthy()
    expect(getByTestId('sessions-body')).toBeTruthy()
    expect(queryByTestId('bots-body')).toBeNull()

    // Clicking the BOTS tab swaps the overlay to the docked pane.
    fireEvent.pointerDown(overlayTab('bots')!, { button: 0 })
    expect(getByTestId('bots-body')).toBeTruthy()
    expect(queryByTestId('sessions-body')).toBeNull()
  })

  it('focuses zone tabs without switching until keyboard activation and retains tab focus', () => {
    const { getByTestId, queryByTestId } = render(<NarrowOverlays />)
    revealPane('sessions')
    const sessions = overlayTab('sessions')!
    const bots = overlayTab('bots')!
    act(() => sessions.focus())

    expect(sessions.tabIndex).toBe(0)
    expect(bots.tabIndex).toBe(-1)
    fireEvent.keyDown(sessions, { key: 'ArrowRight' })
    expect(globalThis.document.activeElement).toBe(bots)
    expect(getByTestId('sessions-body')).toBeTruthy()
    expect(queryByTestId('bots-body')).toBeNull()
    fireEvent.keyDown(bots, { key: 'Enter' })
    expect(getByTestId('bots-body')).toBeTruthy()
    expect(queryByTestId('sessions-body')).toBeNull()
    expect(globalThis.document.activeElement).toBe(overlayTab('bots'))
  })

  it('keeps the stripless form for a zone with a single collapsible', () => {
    // Direct set: declareDefaultTree only ADOPTS into an existing tree — it
    // would keep the beforeEach zone (with bots) instead of replacing it.
    $layoutTree.set(split('row', [group(['sessions']), group(['workspace'])]))

    const { getByTestId } = render(<NarrowOverlays />)

    revealPane('sessions')

    expect(getByTestId('sessions-body')).toBeTruthy()
    expect(overlayTab('sessions')).toBeNull()
  })

  it('pads the overlay below the native window controls on macOS', () => {
    // Ground truth for "the SESSIONS tab strip slides under the traffic
    // lights on a narrow window" (#110033). The overlay starts at the
    // viewport's top edge, so without a reservation its tab strip sits under
    // the native controls.
    Object.defineProperty(window, 'hermesDesktop', { configurable: true, value: {} })
    $connection.set({ windowButtonPosition: { x: 24, y: 0 } } as never)
    // jsdom has no layout: the overlay fills the viewport's top-left corner.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      bottom: 800,
      height: 800,
      left: 0,
      right: 237,
      toJSON: () => ({}),
      top: 0,
      width: 237,
      x: 0,
      y: 0
    } as DOMRect)

    render(<NarrowOverlays />)
    revealPane('sessions')

    // Controls rect = { x: 0, y: 0, width: 24 + 58, height: 34 }; the
    // reservation is the overlap's bottom edge, so the strip starts below it.
    const overlay = document.querySelector<HTMLElement>('[data-narrow-overlay="sessions"]')
    expect(overlay?.style.paddingTop).toBe('34px')
    // The reserved band stays a window-drag target, as in a docked TreeGroup.
    const dragSpacer = overlay?.querySelector<HTMLElement>('[aria-hidden="true"]')
    expect(dragSpacer).not.toBeNull()
    expect(dragSpacer?.style.height).toBe('34px')
  })

  it('honors the user drag width, not the declared width, when the zone collapsed', () => {
    // The sash writes a widthOverride per shown pane of the zone; the overlay
    // must size from the same resolution the docked zone uses (fixedTrackSize
    // = declared max() refined by overrides), not from data.width alone.
    // jsdom's CSSOM drops the min() wrapper from style.width, so the rendered
    // width is unobservable here — assert the overlay's own resolution
    // (narrowOverlayWidth, the pure helper the component styles from) against
    // the live tree + store the mounted overlay saw.
    setPaneWidthOverride('sessions', 170)
    setPaneWidthOverride('bots', 170)

    const { container } = render(<NarrowOverlays />)

    revealPane('bots')

    const overlay = container.querySelector<HTMLElement>('[data-narrow-overlay]')
    expect(overlay).toBeTruthy()

    const tree = $layoutTree.get()!
    const bots = registry.getArea('panes').find(p => p.id === 'bots')!

    const width = narrowOverlayWidth(
      {
        paneFor: id => registry.getArea('panes').find(p => p.id === id),
        paneGone: () => false,
        overrides: $paneStates.get()
      },
      tree,
      bots
    )

    // The user dragged the zone to 170px; the declared 260px must lose. The
    // drawer still refuses to resolve below the readable floor (a collapsed
    // side's 28px rail must never become a drawer width).
    expect(width).toBe('max(200px, 170px)')
    expect(width).not.toBe('260px')

    // And the seamless fallback: without a tree the declared width still
    // sizes the overlay.
    expect(narrowOverlayWidth({ paneFor: () => undefined, paneGone: () => false, overrides: {} }, null, bots)).toBe(
      'max(200px, 260px)'
    )
  })

  it('never opens as a hairline when the revealed zone sits on a collapsed rail', () => {
    // Collapsing a side shrinks its track to the rail (28px). The reveal then
    // inherited that track and opened a 28px drawer, which on a phone reads as
    // "the sidebar did not open at all". A floating drawer must stay readable.
    setPaneWidthOverride('sessions', 28)

    const tree = $layoutTree.get()!

    expect(tree).toBeTruthy()

    const sessions = registry.getArea('panes').find(p => p.id === 'sessions')!
    const width = narrowOverlayWidth(
      {
        paneFor: id => registry.getArea('panes').find(p => p.id === id),
        paneGone: () => false,
        overrides: $paneStates.get()
      },
      tree,
      sessions
    )

    // Whatever the nested resolution is, the readable floor wraps it.
    expect(width.startsWith('max(200px,')).toBe(true)
    expect(width).not.toBe('28px')
    expect(width).not.toBe('max(28px, 170px)')
  })
})

describe('narrow overlay touch reveal', () => {
  // The phone bug this covers: the edge strip's only handler is onMouseEnter,
  // which a finger never fires, so swiping the left edge did nothing and the
  // sessions sidebar could only be opened from the titlebar button.
  const gesture = (points: [number, number][], pointerType = 'touch') => {
    const [x0, y0] = points[0]
    fireEvent.pointerDown(globalThis.document, { clientX: x0, clientY: y0, pointerId: 7, pointerType })
    points.slice(1).forEach(([clientX, clientY]) => {
      fireEvent.pointerMove(globalThis.document, { clientX, clientY, pointerId: 7, pointerType })
    })
    const [x, y] = points[points.length - 1]
    fireEvent.pointerUp(globalThis.document, { clientX: x, clientY: y, pointerId: 7, pointerType })
  }

  it('reveals the sessions sidebar when a finger swipes right from the left edge', () => {
    const { queryByTestId } = render(<NarrowOverlays />)
    expect(queryByTestId('sessions-body')).toBeNull()

    gesture([
      [6, 400],
      [40, 402],
      [90, 404]
    ])

    expect(queryByTestId('sessions-body')).toBeTruthy()
    expect(globalThis.document.querySelector('[data-narrow-overlay="sessions"]')).toBeTruthy()
  })

  it('reveals the sessions sidebar from the widened edge lane, past Android’s back strip', () => {
    const { queryByTestId } = render(<NarrowOverlays />)
    expect(queryByTestId('sessions-body')).toBeNull()

    gesture([
      [48, 400],
      [80, 402],
      [120, 404]
    ])

    expect(queryByTestId('sessions-body')).toBeTruthy()
    expect(globalThis.document.querySelector('[data-narrow-overlay="sessions"]')).toBeTruthy()
  })

  it('leaves the overlay shut when the drag from the edge is vertical (list scrolling)', () => {
    const { queryByTestId } = render(<NarrowOverlays />)

    gesture([
      [6, 400],
      [10, 440],
      [14, 500]
    ])

    expect(queryByTestId('sessions-body')).toBeNull()
    expect(globalThis.document.querySelector('[data-narrow-overlay]')).toBeNull()
  })

  it('ignores a horizontal swipe that starts away from the edge', () => {
    const { queryByTestId } = render(<NarrowOverlays />)

    gesture([
      [300, 400],
      [360, 400],
      [400, 400]
    ])

    expect(queryByTestId('sessions-body')).toBeNull()
  })

  it('leaves the pointer (mouse) path to the hover strip', () => {
    const { queryByTestId } = render(<NarrowOverlays />)

    gesture(
      [
        [6, 400],
        [40, 400],
        [90, 400]
      ],
      'mouse'
    )

    expect(queryByTestId('sessions-body')).toBeNull()
  })
})

describe('narrow overlay touch lane', () => {
  // A real phone bug the pointer tests above cannot catch: Android Chrome claims
  // a horizontal drag for its own history swipe and cancels the pointer stream
  // (`pointercancel`) before the drawer moves, so the pointer-only edge gesture
  // verified here did nothing on the device. The lane now handles touch itself
  // and preventDefaults the start, which is what takes the gesture away from the
  // browser.
  const fire = (type: string, touches: [number, number][], changed?: [number, number]) => {
    const event = new Event(type, { bubbles: true, cancelable: true })

    Object.defineProperty(event, 'touches', { value: touches.map(([clientX, clientY]) => ({ clientX, clientY })) })
    Object.defineProperty(event, 'changedTouches', {
      value: (changed ? [changed] : touches).map(([clientX, clientY]) => ({ clientX, clientY }))
    })

    return globalThis.document.dispatchEvent(event)
  }

  it('claims a touch that starts in the edge lane, then opens the drawer', () => {
    const { queryByTestId } = render(<NarrowOverlays />)
    expect(queryByTestId('sessions-body')).toBeNull()

    let claimed = true

    act(() => {
      claimed = fire('touchstart', [[48, 400]])
      fire('touchmove', [[130, 402]])
      fire('touchend', [], [130, 402])
    })

    // default prevented = Chrome's history swipe never gets this gesture
    expect(claimed).toBe(false)
    expect(queryByTestId('sessions-body')).toBeTruthy()
    expect(globalThis.document.querySelector('[data-narrow-overlay="sessions"]')).toBeTruthy()
  })

  it('opens on a tap of the 12px strip itself', () => {
    const { queryByTestId } = render(<NarrowOverlays />)

    act(() => {
      fire('touchstart', [[6, 400]])
      fire('touchend', [], [6, 400])
    })

    expect(queryByTestId('sessions-body')).toBeTruthy()
  })

  it('leaves a touch that starts away from the edge to the page', () => {
    const { queryByTestId } = render(<NarrowOverlays />)

    let claimed = false

    act(() => {
      claimed = fire('touchstart', [[300, 400]])
      fire('touchmove', [[380, 400]])
      fire('touchend', [], [380, 400])
    })

    expect(claimed).toBe(true)
    expect(queryByTestId('sessions-body')).toBeNull()
  })

  it('cancels the lane when the drag turns vertical (list scrolling)', () => {
    const { queryByTestId } = render(<NarrowOverlays />)

    act(() => {
      fire('touchstart', [[48, 400]])
      fire('touchmove', [[50, 470]])
      fire('touchend', [], [50, 470])
    })

    expect(queryByTestId('sessions-body')).toBeNull()
  })
})

describe('narrow overlay touch lane never eats a tap', () => {
  // A phone reports the drawer never opening, from the gesture AND from the
  // labelled Sessions button. The lane preventDefaults every touch in its first
  // 64px, and preventDefault on touchstart cancels the browser's synthetic
  // click — so the one visible no-gesture path (the titlebar's Sessions button,
  // x 14..101) was dead on the device while every document-level dispatch in
  // this suite stayed green. jsdom has no layout, so coordinates are faked.
  const touch = (target: EventTarget, type: string, x: number, y: number) => {
    const event = new Event(type, { bubbles: true, cancelable: true })
    const point = { clientX: x, clientY: y }

    Object.defineProperty(event, 'touches', { value: type === 'touchend' ? [] : [point] })
    Object.defineProperty(event, 'changedTouches', { value: [point] })

    return target.dispatchEvent(event)
  }

  it('lets a tap on a control inside the edge lane through', () => {
    const { getByTestId, queryByTestId } = render(
      <>
        <button data-testid="lane-button" type="button">
          Sessions
        </button>
        <NarrowOverlays />
      </>
    )
    const button = getByTestId('lane-button')

    let claimed = true

    act(() => {
      claimed = touch(button, 'touchstart', 48, 20)
      touch(button, 'touchend', 48, 20)
    })

    // Not default-prevented: the browser still synthesizes the click.
    expect(claimed).toBe(true)
    expect(queryByTestId('sessions-body')).toBeNull()
  })

  it('does not claim a touch that starts on the open drawer', () => {
    const { queryByTestId } = render(<NarrowOverlays />)

    revealPane('sessions')

    const overlay = globalThis.document.querySelector<HTMLElement>('[data-narrow-overlay="sessions"]')

    expect(overlay).toBeTruthy()

    let claimed = true

    act(() => {
      claimed = touch(overlay!, 'touchstart', 20, 300)
      touch(overlay!, 'touchend', 20, 300)
    })

    expect(claimed).toBe(true)
  })
})

describe('narrow overlay reveal recovers a hidden pane', () => {
  // A phone has no zone menu and no ⌘B. When the sessions span is hidden (or a
  // saved layout dropped it) every reveal path — the edge swipe and the
  // titlebar's labelled Sessions button — used to find no collapsible and go
  // inert: the sessions sidebar could never appear again on that device.
  it('re-adopts a hidden pane instead of ignoring the reveal', () => {
    asBrowserHost()
    $hiddenTreePanes.set(new Set(['sessions']))

    const { queryByTestId } = render(<NarrowOverlays />)

    expect(queryByTestId('sessions-body')).toBeNull()

    revealPane('chat-sidebar')

    expect($hiddenTreePanes.get().has('sessions')).toBe(false)
    expect(queryByTestId('sessions-body')).toBeTruthy()
    expect(globalThis.document.querySelector('[data-narrow-overlay="sessions"]')).toBeTruthy()
  })
})
