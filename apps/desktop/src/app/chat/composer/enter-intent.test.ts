import { describe, expect, it } from 'vitest'

import { composerEnterIntent } from './enter-intent'

const enter = (modifiers: Partial<KeyboardEvent> = {}) =>
  composerEnterIntent({
    altKey: false,
    ctrlKey: false,
    key: 'Enter',
    metaKey: false,
    shiftKey: false,
    ...modifiers
  })

describe('composer Enter intent', () => {
  it('sends on plain Enter', () => {
    expect(enter()).toBe('submit')
  })

  it('sends on Ctrl/Cmd+Enter', () => {
    expect(enter({ ctrlKey: true })).toBe('submit')
    expect(enter({ metaKey: true })).toBe('submit')
  })

  it('inserts a line break on Shift+Enter', () => {
    expect(enter({ shiftKey: true })).toBe('newline')
  })

  it('does not send on Alt+Enter', () => {
    expect(enter({ altKey: true })).toBe('other')
  })

  it('ignores non-Enter keys', () => {
    expect(
      composerEnterIntent({ altKey: false, ctrlKey: false, key: 'a', metaKey: false, shiftKey: false })
    ).toBe('other')
  })
})
