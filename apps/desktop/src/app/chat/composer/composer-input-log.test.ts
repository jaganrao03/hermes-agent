// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { composerKeyLogEnabled, describeComposerKeyDown, noteComposerKeyEvent, resetComposerKeyLog } from './composer-input-log'

const OVERLAY_ID = 'hermes-composer-key-log'

beforeEach(() => {
  resetComposerKeyLog()
  window.localStorage.clear()
  window.history.replaceState({}, '', '/')
})

afterEach(() => {
  resetComposerKeyLog()
  window.localStorage.clear()
  window.history.replaceState({}, '', '/')
})

describe('composer input log', () => {
  it('stays off and paints nothing until asked', () => {
    expect(composerKeyLogEnabled()).toBe(false)

    noteComposerKeyEvent('kd key=Enter kc=229')

    expect(document.getElementById(OVERLAY_ID)).toBeNull()
    expect(window.localStorage.getItem('hermes:composer-key-log')).toBeNull()
  })

  it('turns on with ?debugkeys=1 and remembers it across the login redirect', () => {
    window.history.replaceState({}, '', '/?debugkeys=1')

    expect(composerKeyLogEnabled()).toBe(true)
    expect(window.localStorage.getItem('hermes:composer-key-log')).toBe('1')

    // A reload without the query keeps logging: that is how a phone survives
    // the OAuth bounce back to the app.
    resetComposerKeyLog()
    window.history.replaceState({}, '', '/')

    expect(composerKeyLogEnabled()).toBe(true)
  })

  it('turns back off with ?debugkeys=0', () => {
    window.history.replaceState({}, '', '/?debugkeys=1')

    expect(composerKeyLogEnabled()).toBe(true)

    resetComposerKeyLog()
    window.history.replaceState({}, '', '/?debugkeys=0')

    expect(composerKeyLogEnabled()).toBe(false)
    expect(window.localStorage.getItem('hermes:composer-key-log')).toBeNull()
  })

  it('shows the events on screen and exposes them on window', () => {
    window.history.replaceState({}, '', '/?debugkeys=1')

    noteComposerKeyEvent('kd key=Enter code=Enter kc=229 comp=0')
    noteComposerKeyEvent('bi type=insertParagraph data=- comp=0')

    const overlay = document.getElementById(OVERLAY_ID)

    expect(overlay).not.toBeNull()
    expect(overlay?.textContent).toContain('kc=229')
    expect(overlay?.textContent).toContain('type=insertParagraph')
    expect(String((window as unknown as Record<string, unknown>).__hermesComposerKeyLog)).toContain('insertParagraph')
  })

  it('describes a keydown with the fields Android has to be judged on', () => {
    const line = describeComposerKeyDown({
      key: 'Enter',
      code: 'Enter',
      keyCode: 229,
      isComposing: true,
      shiftKey: false,
      ctrlKey: false,
      altKey: false,
      metaKey: false
    } as KeyboardEvent)

    expect(line).toContain('key=Enter')
    expect(line).toContain('kc=229')
    expect(line).toContain('comp=1')
  })
})
