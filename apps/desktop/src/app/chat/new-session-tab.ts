import type { useSessionActions } from '@/app/session/hooks/use-session-actions'
import { $workspaceMode, $workspaceNewSessionTarget, $workspaceOwnerKey } from '@/components/pane-shell/workspace-scope'
import { translateNow } from '@/i18n'
import { dismissNotification, notify } from '@/store/notifications'

type OpenNewSessionTile = ReturnType<typeof useSessionActions>['openNewSessionTile']

// The draft tab only exists once session.create answers, so until then the
// reuse check cannot see it. Clicks meanwhile belong to that pending draft
// (the create fronts it when it lands) rather than each starting a twin. The
// latch is per window, like the tab strip, and clears on success or failure.
let pendingDraftCreate: null | Promise<void> = null

// A tab cannot appear until session.create answers, and a busy gateway can take
// seconds. Past this much silence the click has to say something, or it reads
// as the dead button it used to be.
const NOTICE_AFTER_MS = 700
const NOTICE_ID = 'new-session-tab-opening'

function withOpeningNotice(opening: Promise<void>): Promise<void> {
  const notice = setTimeout(
    () =>
      notify({
        id: NOTICE_ID,
        kind: 'info',
        message: translateNow('zones.openingNewSession'),
        durationMs: 60_000
      }),
    NOTICE_AFTER_MS
  )

  return opening.finally(() => {
    clearTimeout(notice)
    dismissNotification(NOTICE_ID)
  })
}

/**
 * The tab-strip "+" and ⌘T: open a new session as its own tab (stacked into
 * the workspace zone) WITHOUT polluting the session list. Created
 * `listed: false`, so each new tab's in-memory session stays out of the
 * sidebar until its first message persists a turn and a refresh surfaces it —
 * Cursor-style.
 *
 * A click ALWAYS mints a tab. It used to front an existing untouched blank
 * draft (main or tab) instead of creating one (#145594, "only one blank"), but
 * that made the button a silent no-op exactly when it is most likely clicked:
 * a window sitting on a fresh blank chat produced no new tab, no focus change
 * and no feedback at all, so "+" read as broken. A pending create is the only
 * thing that still suppresses a second one — its tab lands on that same draft.
 *
 * Bot Mode aims the "+" at the selected bot's own profile. Anything short of
 * an exact route — a group chat's `blocked` target, an orphaned roster row —
 * falls THROUGH to the ordinary session rather than refusing: the main strip
 * carries plain session tabs alongside bot chats, so a "+" there must never
 * be dead just because the sidebar's current selection has nowhere to route.
 */
export function openNewSessionTab(openNewSessionTile: OpenNewSessionTile): void {
  const workspaceOwnerKey = $workspaceOwnerKey.get()
  const workspaceNewSessionTarget = $workspaceNewSessionTarget.get()

  if ($workspaceMode.get() === 'bots' && workspaceNewSessionTarget?.kind === 'route' && workspaceOwnerKey) {
    void withOpeningNotice(
      openNewSessionTile('center', {
        listed: false,
        route: workspaceNewSessionTarget.route,
        workspaceScope: {
          ownerRoute: workspaceNewSessionTarget.route,
          workspaceMode: 'bots',
          workspaceOwnerKey
        }
      })
    )

    return
  }

  if (pendingDraftCreate) {
    return
  }

  const create = withOpeningNotice(openNewSessionTile('center', { listed: false })).finally(() => {
    if (pendingDraftCreate === create) {
      pendingDraftCreate = null
    }
  })

  pendingDraftCreate = create
}
