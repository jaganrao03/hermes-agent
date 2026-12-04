// @vitest-environment jsdom
// Phone and tablet browsers insert a newline on plain Enter; the Send button
// submits. Desktop and TV browsers keep Enter-to-send. Shift+Enter always adds
// a line, Ctrl/Cmd+Enter still submits, and Alt+Enter is not a shortcut.
import { AssistantRuntimeProvider, useExternalStoreRuntime } from '@assistant-ui/react'
import type { ThreadMessageLike } from '@assistant-ui/react'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { I18nProvider } from '@/i18n'
import { $touchPointer } from '@/lib/touch-interaction'
import { mainComposerScope } from '@/store/composer'

import { composerPlainText, RICH_INPUT_SLOT } from './rich-editor'
import type { ChatBarState } from './types'

import { ChatBar } from './index'

const DESKTOP_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36'

const PHONE_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36'

const TABLET_UA =
  'Mozilla/5.0 (Linux; Android 13; SM-X700) AppleWebKit/537.36 Chrome/131.0 Safari/537.36'

const TV_UA =
  'Mozilla/5.0 (Linux; Android 12; BRAVIA 4K GB ATV3) AppleWebKit/537.36 Chrome/131.0 Safari/537.36'

const originalUserAgent = Object.getOwnPropertyDescriptor(window.navigator, 'userAgent')

const state: ChatBarState = {
  model: { canSwitch: false, model: '', provider: '' },
  tools: { enabled: false, label: '' },
  voice: { enabled: false, active: false }
}

function setUserAgent(userAgent: string) {
  Object.defineProperty(window.navigator, 'userAgent', { configurable: true, value: userAgent })
}

afterEach(() => {
  cleanup()
  $touchPointer.set(false)
  delete document.documentElement.dataset.hermesDesktopHost
  mainComposerScope.clear()

  if (originalUserAgent) {
    Object.defineProperty(window.navigator, 'userAgent', originalUserAgent)
  } else {
    delete (window.navigator as { userAgent?: string }).userAgent
  }
})

function Harness({ onSubmit }: { onSubmit: (text: string) => Promise<boolean> }) {
  const runtime = useExternalStoreRuntime({
    convertMessage: (message: ThreadMessageLike) => message,
    isRunning: false,
    messages: [] as ThreadMessageLike[],
    onNew: async () => {}
  })

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <MemoryRouter>
        <I18nProvider configClient={null} initialLocale="en">
          <ChatBar
            busy={false}
            disabled={false}
            gateway={null}
            onCancel={vi.fn()}
            onSubmit={onSubmit}
            state={state}
          />
        </I18nProvider>
      </MemoryRouter>
    </AssistantRuntimeProvider>
  )
}

async function typeHello(touch: boolean, browserHosted = touch, userAgent = DESKTOP_UA) {
  setUserAgent(userAgent)
  $touchPointer.set(touch)

  if (browserHosted) {
    document.documentElement.dataset.hermesDesktopHost = 'browser'
  } else {
    delete document.documentElement.dataset.hermesDesktopHost
  }

  const onSubmit = vi.fn(async (_text: string) => true)
  const view = render(<Harness onSubmit={onSubmit} />)
  const editor = view.container.querySelector<HTMLElement>(`[data-slot="${RICH_INPUT_SLOT}"]`)!

  // jsdom does not make contenteditable focusable like Chromium does.
  editor.tabIndex = 0

  await act(async () => {
    editor.focus()
    editor.textContent = 'hello'
    // jsdom leaves no caret after a textContent write; a real browser has it
    // right after the last character typed.
    const caret = document.createRange()

    caret.selectNodeContents(editor)
    caret.collapse(false)

    const selection = window.getSelection()!

    selection.removeAllRanges()
    selection.addRange(caret)

    fireEvent.input(editor)
  })

  return { ...view, editor, onSubmit }
}

describe('composer Enter by surface', () => {
  it('adds a line on plain Enter in a phone browser', async () => {
    const { editor, onSubmit } = await typeHello(true, true, PHONE_UA)

    let notPrevented = true

    await act(async () => {
      notPrevented = fireEvent.keyDown(editor, { key: 'Enter' })
    })

    // The composer inserts the break itself rather than trusting the keyboard's
    // IME to deliver one, so the default is stopped and a newline must be there.
    expect(notPrevented).toBe(false)
    expect(composerPlainText(editor)).toBe('hello\n')
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('adds a line on plain Enter in a tablet browser', async () => {
    const { editor, onSubmit } = await typeHello(true, true, TABLET_UA)

    let notPrevented = true

    await act(async () => {
      notPrevented = fireEvent.keyDown(editor, { key: 'Enter' })
    })

    expect(notPrevented).toBe(false)
    expect(composerPlainText(editor)).toBe('hello\n')
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('submits from the Send button in a phone browser', async () => {
    const { editor, onSubmit, getByRole } = await typeHello(true, true, PHONE_UA)

    await act(async () => {
      fireEvent.keyDown(editor, { key: 'Enter' })
    })

    expect(onSubmit).not.toHaveBeenCalled()

    await act(async () => {
      fireEvent.click(getByRole('button', { name: 'Send' }))
    })

    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    // The line the user opened with Enter is theirs to keep, trailing break and all.
    expect(onSubmit.mock.calls[0]?.[0]).toBe('hello\n')
  })

  it('sends for Ctrl+Enter on a phone browser', async () => {
    const { editor, onSubmit } = await typeHello(true, true, PHONE_UA)

    let notPrevented = false

    await act(async () => {
      notPrevented = fireEvent.keyDown(editor, { ctrlKey: true, key: 'Enter' })
    })

    expect(notPrevented).toBe(false)
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    expect(onSubmit.mock.calls[0]?.[0]).toBe('hello')
  })

  it('keeps Enter-to-send on a desktop browser', async () => {
    const { editor, onSubmit } = await typeHello(false, true, DESKTOP_UA)

    await act(async () => {
      fireEvent.keyDown(editor, { key: 'Enter' })
    })

    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    expect(onSubmit.mock.calls[0]?.[0]).toBe('hello')
  })

  it('keeps Enter-to-send on a TV browser', async () => {
    const { editor, onSubmit } = await typeHello(false, true, TV_UA)

    let notPrevented = false

    await act(async () => {
      notPrevented = fireEvent.keyDown(editor, { key: 'Enter' })
    })

    expect(notPrevented).toBe(false)
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    expect(onSubmit.mock.calls[0]?.[0]).toBe('hello')
  })

  it('inserts a line break on Shift+Enter in a phone browser', async () => {
    const { editor, onSubmit } = await typeHello(true, true, PHONE_UA)

    await act(async () => {
      fireEvent.keyDown(editor, { key: 'Enter', shiftKey: true })
    })

    expect(composerPlainText(editor)).toBe('hello\n')
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('keeps Enter-to-send in the native desktop app', async () => {
    const { editor, onSubmit } = await typeHello(false, false, DESKTOP_UA)

    await act(async () => {
      fireEvent.keyDown(editor, { key: 'Enter' })
    })

    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalled())
    expect(onSubmit.mock.calls[0]?.[0]).toBe('hello')
  })
})

// Android Chrome announces the edit before making it, and on a soft keyboard
// that announcement is sometimes the ONLY event the composer gets — the IME
// swallows the keydown entirely or reports it as keyCode 229. Emulate the phone
// side of that contract: a beforeinput with no keydown in front of it.
describe('composer Enter as an Android beforeinput', () => {
  const fireBeforeInput = (editor: HTMLElement, inputType: string) =>
    fireEvent(editor, new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType }))

  it('inserts a newline from insertParagraph', async () => {
    const { editor, onSubmit } = await typeHello(true, true, PHONE_UA)

    await act(async () => {
      fireBeforeInput(editor, 'insertParagraph')
    })

    expect(composerPlainText(editor)).toBe('hello\n')
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('inserts a newline from insertLineBreak', async () => {
    const { editor, onSubmit } = await typeHello(true, true, PHONE_UA)

    await act(async () => {
      fireBeforeInput(editor, 'insertLineBreak')
    })

    expect(composerPlainText(editor)).toBe('hello\n')
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('does not add a second line when the keydown already made one', async () => {
    const { editor } = await typeHello(true, true, PHONE_UA)

    // A keydown the composer handled itself stops the default, so the engine
    // never fires beforeinput for it — but a duplication guard still matters.
    await act(async () => {
      fireEvent.keyDown(editor, { key: 'Enter' })
    })

    await act(async () => {
      fireBeforeInput(editor, 'insertParagraph')
    })

    expect(composerPlainText(editor)).toBe('hello\n')
  })

  it('leaves a desktop browser to its own editing pipeline', async () => {
    const { editor, onSubmit } = await typeHello(false, true, DESKTOP_UA)

    let notPrevented = true

    await act(async () => {
      notPrevented = fireBeforeInput(editor, 'insertParagraph')
    })

    // Desktop Enter is Enter-to-send; the break arrives from Shift+Enter through
    // the keydown path, so the engine keeps this one.
    expect(notPrevented).toBe(true)
    expect(composerPlainText(editor)).toBe('hello')
    expect(onSubmit).not.toHaveBeenCalled()
  })
})
