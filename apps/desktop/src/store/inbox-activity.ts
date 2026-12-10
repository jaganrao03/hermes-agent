import { computed } from 'nanostores'

import type { SessionInfo } from '@/types/hermes'

import { $activeConnectionId } from './connections'
import { $primaryGatewayRoute } from './gateway-primary-route'
import { $activeGatewayProfile, normalizeProfileKey } from './profile'
import { $approvalRequests } from './prompts'
import { $messagingSessions, $sessions, $unlistedSessionOwnerRows } from './session'
import { runtimeSessionOwner, storedSessionIdForRuntimeId } from './session-states'

interface InboxOwner {
  connectionId: string | null
  profile: string
}

export interface InboxActivity {
  id: string
  kind: 'approval' | 'reply'
  title: string | null
  at?: number
}

interface ApprovalSignal {
  id: string
  owner?: InboxOwner
}

export function selectInboxActivity(
  active: InboxOwner,
  primary: string | null,
  rows: readonly SessionInfo[],
  approvals: readonly ApprovalSignal[]
): InboxActivity[] {
  const matches = (owner: InboxOwner) =>
    (owner.connectionId || 'local') === (active.connectionId || 'local') &&
    normalizeProfileKey(owner.profile) === normalizeProfileKey(active.profile)
  const scoped = new Map<string, SessionInfo>()
  const entries = new Map<string, InboxActivity>()

  for (const row of rows) {
    if (
      matches({ connectionId: row.connection_id || primary, profile: row.profile || 'default' }) &&
      !scoped.has(row.id) &&
      !row.archived &&
      !row.provisional
    ) {
      scoped.set(row.id, row)

      if (row.unread && row.source !== 'cron') {
        entries.set(row.id, { id: row.id, kind: 'reply', title: row.title, at: row.last_active })
      }
    }
  }

  for (const { id, owner } of approvals) {
    if (owner && matches(owner)) {
      const row = scoped.get(id)
      entries.set(id, { id, kind: 'approval', title: row?.title ?? null, at: row?.last_active })
    }
  }

  return [...entries.values()].sort((a, b) => (b.at ?? 0) - (a.at ?? 0))
}

export const $inboxActivity = computed(
  [
    $activeConnectionId,
    $activeGatewayProfile,
    $primaryGatewayRoute,
    $sessions,
    $messagingSessions,
    $unlistedSessionOwnerRows,
    $approvalRequests
  ],
  (connectionId, profile, primary, sessions, messaging, unlisted, requests) => {
    const rows = [...sessions, ...messaging, ...unlisted]
    const approvals = Object.values(requests).flatMap(({ sessionId, owner: requestOwner }) => {
      if (!sessionId) {
        return []
      }

      const storedId = storedSessionIdForRuntimeId(sessionId) ?? sessionId
      const owner = runtimeSessionOwner(sessionId)
      const scoped =
        typeof owner === 'object' && owner
          ? { connectionId: owner.connectionId, profile: owner.targetProfile || owner.profile }
          : typeof owner === 'string'
            ? { connectionId: null, profile: owner }
            : undefined

      return [{ id: storedId, owner: requestOwner ?? scoped }]
    })

    return selectInboxActivity({ connectionId, profile }, primary.connectionId, rows, approvals)
  }
)
