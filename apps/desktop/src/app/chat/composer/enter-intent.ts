export type ComposerEnterIntent = 'newline' | 'other' | 'submit'

type KeyboardModifiers = Pick<KeyboardEvent, 'altKey' | 'ctrlKey' | 'key' | 'metaKey' | 'shiftKey'>

export interface ComposerEnterOptions {
  /** Phone or tablet: plain Enter adds a line; an explicit Send press submits. */
  plainEnterNewline?: boolean
}

/**
 * Desktop/TV: Enter submits; Shift+Enter inserts a line break.
 * Phone/tablet: plain Enter inserts a line break; Ctrl/Cmd+Enter still submits
 * for hardware keyboards, and Shift+Enter never submits.
 *
 * Alt+Enter is deliberately outside the design (`other`), never a send.
 */
export const composerEnterIntent = (
  event: KeyboardModifiers,
  { plainEnterNewline = false }: ComposerEnterOptions = {}
): ComposerEnterIntent => {
  if (event.key !== 'Enter' || event.altKey) {
    return 'other'
  }

  if (event.shiftKey && !event.ctrlKey && !event.metaKey) {
    return 'newline'
  }

  if (plainEnterNewline && !event.ctrlKey && !event.metaKey) {
    return 'newline'
  }

  return 'submit'
}
