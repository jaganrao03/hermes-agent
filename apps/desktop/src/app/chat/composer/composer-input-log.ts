// A phone-only diagnosis surface: what does the soft keyboard actually send?
//
// Desktop Chromium gives you keydown Enter long before anything happens, so the
// composer can reason about intent. Android forwards the same key through the
// IME instead — keyCode 229, sometimes mid-composition, sometimes with no
// keydown at all — and the only honest way to know which is to look at the
// device. This module keeps the last few keyboard events on screen so a phone
// can be asked to show them.
//
// Enabled by opening the app with ?debugkeys=1 (persisted in localStorage, so
// it survives the login redirect); ?debugkeys=0 turns it back off.

const STORAGE_KEY = 'hermes:composer-key-log'
const MAX_LINES = 24
const OVERLAY_ID = 'hermes-composer-key-log'

let enabled: boolean | null = null
let overlay: HTMLElement | null = null
const lines: string[] = []

export function composerKeyLogEnabled(): boolean {
  if (enabled !== null) {
    return enabled
  }

  try {
    const params = new URLSearchParams(window.location.search)
    const flag = params.get('debugkeys')

    if (flag === '1') {
      window.localStorage.setItem(STORAGE_KEY, '1')
      enabled = true
    } else if (flag === '0') {
      window.localStorage.removeItem(STORAGE_KEY)
      enabled = false
    } else {
      enabled = window.localStorage.getItem(STORAGE_KEY) === '1'
    }
  } catch {
    enabled = false
  }

  return enabled
}

/** Escape what a phone keyboard really sends into one fixed-width line. */
function escapeValue(value: string | null | undefined, max = 40): string {
  if (value === null || value === undefined) {
    return '-'
  }

  const escaped = value.replace(/\n/g, '\\n').replace(/\t/g, '\\t').replace(/\r/g, '\\r')

  return escaped.length > max ? `${escaped.slice(0, max)}…` : escaped
}

function ensureOverlay(): HTMLElement | null {
  if (typeof document === 'undefined') {
    return null
  }

  if (overlay?.isConnected) {
    return overlay
  }

  const element = document.createElement('pre')

  element.id = OVERLAY_ID
  element.style.cssText = [
    'position:fixed',
    'left:8px',
    'right:8px',
    'top:8px',
    'z-index:2147483000',
    'margin:0',
    'padding:8px',
    'max-height:38vh',
    'overflow:auto',
    'border-radius:8px',
    'background:rgba(0,0,0,0.82)',
    'color:#7cf07c',
    'font:11px/1.35 ui-monospace,SFMono-Regular,Menlo,monospace',
    'white-space:pre-wrap',
    'word-break:break-all',
    'user-select:text',
    '-webkit-user-select:text',
    'pointer-events:auto'
  ].join(';')
  element.textContent = 'keyboard log — press Enter a few times'

  document.body.append(element)
  overlay = element

  return element
}

export function noteComposerKeyEvent(line: string) {
  if (!composerKeyLogEnabled()) {
    return
  }

  const stamp = performance.now().toFixed(0).padStart(6, ' ')

  lines.push(`${stamp} ${line}`)

  while (lines.length > MAX_LINES) {
    lines.shift()
  }

  const element = ensureOverlay()

  if (element) {
    element.textContent = lines.join('\n')
  }

  // Also reachable from a connected devtools session, and copyable by long-press
  // on the overlay itself.
  ;(window as unknown as Record<string, unknown>).__hermesComposerKeyLog = lines.join('\n')
}

/** One line per keydown: everything Chromium tells us about the key. */
export function describeComposerKeyDown(event: KeyboardEvent): string {
  return [
    'kd',
    `key=${escapeValue(event.key, 16)}`,
    `code=${escapeValue(event.code, 18)}`,
    `kc=${event.keyCode}`,
    `comp=${event.isComposing ? 1 : 0}`,
    `shift=${event.shiftKey ? 1 : 0}`,
    `ctrl=${event.ctrlKey ? 1 : 0}`,
    `alt=${event.altKey ? 1 : 0}`,
    `meta=${event.metaKey ? 1 : 0}`
  ].join(' ')
}

/** One line per beforeinput: the input type is the engine's own verdict. */
export function describeComposerBeforeInput(event: InputEvent, text: string): string {
  return ['bi', `type=${escapeValue(event.inputType, 24)}`, `data=${escapeValue(event.data, 20)}`, `comp=${event.isComposing ? 1 : 0}`, `text=${escapeValue(text, 32)}`].join(
    ' '
  )
}

export function describeComposerInput(text: string): string {
  return ['in', `text=${escapeValue(text, 48)}`].join(' ')
}

export function resetComposerKeyLog() {
  lines.length = 0
  overlay?.remove()
  overlay = null
  enabled = null
}
