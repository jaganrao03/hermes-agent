// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'

import { narrowViewportFor } from './store'

describe('touch webapp pane posture', () => {
  it('keeps the cover-screen drawer and docks the unfolded workspace', () => {
    expect(narrowViewportFor(true, 'compact', true)).toBe(true)
    expect(narrowViewportFor(true, 'medium', true)).toBe(false)
  })

  it('leaves narrow laptop and native Portal windows in sheet mode', () => {
    expect(narrowViewportFor(true, 'medium', false)).toBe(true)
    expect(narrowViewportFor(true, 'wide', false)).toBe(false)
  })
})
