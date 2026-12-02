export type ComposerEnterIntent = 'newline' | 'other' | 'submit'

type KeyboardModifiers = Pick<KeyboardEvent, 'altKey' | 'ctrlKey' | 'key' | 'metaKey' | 'shiftKey'>

/** Enter submits on every surface; Shift+Enter inserts a line break. */
export const composerEnterIntent = (event: KeyboardModifiers): ComposerEnterIntent => {
  if (event.key !== 'Enter' || event.altKey) {
    return 'other'
  }

  return event.shiftKey && !event.ctrlKey && !event.metaKey ? 'newline' : 'submit'
}
