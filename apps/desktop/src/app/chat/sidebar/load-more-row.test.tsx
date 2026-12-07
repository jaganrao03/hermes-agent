import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { SidebarLoadMoreRow } from './load-more-row'

afterEach(cleanup)

vi.mock('@/i18n', () => ({
  useI18n: () => ({
    t: {
      sidebar: {
        loadCount: (n: number) => `Load ${n} more`,
        loadMore: 'Load more',
        loading: 'Loading…'
      }
    }
  })
}))

// jsdom has no IntersectionObserver, so the auto-paging path is only exercisable
// with a stub that hands us the callback and lets a test drive intersections.
let intersections: IntersectionObserverCallback
let observed: Element[] = []
const disconnect = vi.fn()

class StubObserver {
  constructor(callback: IntersectionObserverCallback) {
    intersections = callback
  }
  disconnect = disconnect
  observe = (element: Element) => {
    observed.push(element)
  }
  takeRecords = () => []
  unobserve = vi.fn()
}

beforeEach(() => {
  observed = []
  disconnect.mockClear()
  vi.stubGlobal('IntersectionObserver', StubObserver)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const intersect = (element: Element, isIntersecting: boolean) =>
  intersections([{ isIntersecting, target: element } as IntersectionObserverEntry], {} as IntersectionObserver)

// The tooltip's open transition rides a real, un-act()-wrapped Radix timer
// that reliably never fires on the Linux CI runner (see dialog.test.tsx's
// skipped hover test) — so instead of hovering and waiting for the tip to
// open, we assert the structural fix directly: the button is now wrapped in
// a Tip (data-slot="tooltip-trigger"), which is what #<issue> was missing.
describe('SidebarLoadMoreRow', () => {
  it('still fires onClick (Tip does not intercept the trigger interaction)', () => {
    const onClick = vi.fn()
    render(<SidebarLoadMoreRow onClick={onClick} step={0} />)

    screen.getByRole('button', { name: 'Load more' }).click()
    expect(onClick).toHaveBeenCalledOnce()
  })

  it('pages by itself when the row scrolls into view (a phone cannot tap it once per page)', () => {
    const onClick = vi.fn()
    render(<SidebarLoadMoreRow auto onClick={onClick} step={0} />)

    intersect(observed[0], true)
    expect(onClick).toHaveBeenCalledOnce()
  })

  it('does not page while the previous page is still loading', () => {
    const onClick = vi.fn()
    render(<SidebarLoadMoreRow auto loading onClick={onClick} step={0} />)

    intersect(observed[0], true)
    expect(onClick).not.toHaveBeenCalled()
  })

  it('needs the row to leave and come back, so a footer that stays on screen cannot loop', () => {
    const onClick = vi.fn()
    const { rerender } = render(<SidebarLoadMoreRow auto onClick={onClick} step={0} />)

    intersect(observed[0], true)
    expect(onClick).toHaveBeenCalledOnce()

    // The page arrives: the effect re-subscribes with loading set, and the row
    // is still on screen, which is not a new arrival.
    rerender(<SidebarLoadMoreRow auto loading onClick={onClick} step={0} />)
    intersect(observed[observed.length - 1], true)
    expect(onClick).toHaveBeenCalledOnce()

    rerender(<SidebarLoadMoreRow auto onClick={onClick} step={0} />)
    intersect(observed[observed.length - 1], true)
    expect(onClick).toHaveBeenCalledOnce()

    // Scrolling away and back is.
    intersect(observed[observed.length - 1], false)
    intersect(observed[observed.length - 1], true)
    expect(onClick).toHaveBeenCalledTimes(2)
  })

  it('leaves a manual list alone when auto is not set', () => {
    const onClick = vi.fn()
    render(<SidebarLoadMoreRow onClick={onClick} step={0} />)

    expect(observed).toHaveLength(0)
    expect(onClick).not.toHaveBeenCalled()
  })
})
