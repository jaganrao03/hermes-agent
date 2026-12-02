import { describe, expect, it } from 'vitest'

import { composerEnterIntent } from './enter-intent'

const enter = (modifiers: Partial<KeyboardEvent> = {}, plainEnterNewline = false) =>
  composerEnterIntent(
    {
      altKey: false,
      ctrlKey: false,
      key: 'Enter',
      metaKey: false,
      shiftKey: false,
      ...modifiers
    },
    { plainEnterNewline }
  )

describe('composer Enter intent', () => {
  it('sends on plain Enter on desktop and TV', () => {
    expect(enter()).toBe('submit')
  })

  it('adds a line on plain Enter on phone and tablet', () => {
    expect(enter({}, true)).toBe('newline')
  })

  it('sends on Ctrl/Cmd+Enter on every surface', () => {
    expect(enter({ ctrlKey: true })).toBe('submit')
    expect(enter({ metaKey: true })).toBe('submit')
    expect(enter({ ctrlKey: true }, true)).toBe('submit')
    expect(enter({ metaKey: true }, true)).toBe('submit')
  })

  it('inserts a line break on Shift+Enter on every surface', () => {
    expect(enter({ shiftKey: true })).toBe('newline')
    expect(enter({ shiftKey: true }, true)).toBe('newline')
  })

  it('does not send on Alt+Enter', () => {
    expect(enter({ altKey: true })).toBe('other')
    expect(enter({ altKey: true }, true)).toBe('other')
  })

  it('ignores non-Enter keys', () => {
    expect(
      composerEnterIntent({ altKey: false, ctrlKey: false, key: 'a', metaKey: false, shiftKey: false })
    ).toBe('other')
  })
})
