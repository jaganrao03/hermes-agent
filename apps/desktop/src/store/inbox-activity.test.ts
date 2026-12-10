// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'

import type { SessionInfo } from '@/types/hermes'

import { selectInboxActivity } from './inbox-activity'

const row = (id: string, profile: string, connection_id?: string): SessionInfo =>
  ({ id, profile, connection_id, unread: true, source: 'gui', last_active: 42, title: id }) as SessionInfo
const owner = { connectionId: 'host', profile: 'work' }

describe('profile-scoped inbox activity', () => {
  it('does not mix profiles or machines even when session IDs collide', () => {
    expect(
      selectInboxActivity(
        owner,
        'host',
        [row('same', 'default'), row('same', 'work', 'other'), row('same', 'work')],
        []
      )
    ).toEqual([{ kind: 'reply', id: 'same', title: 'same', at: 42 }])
    expect(selectInboxActivity(owner, 'other', [row('old', 'work')], [])).toEqual([])
  })

  it('keeps local approvals off a named connection even if its profile and session id match', () => {
    const approvals = [{ id: 'same', owner: { connectionId: null, profile: 'work' } }]
    expect(selectInboxActivity(owner, 'host', [], approvals)).toEqual([])
    expect(selectInboxActivity({ ...owner, connectionId: 'local' }, 'host', [], approvals)).toEqual([
      { at: undefined, id: 'same', kind: 'approval', title: null }
    ])
  })

  it('shows only proved approvals, keeps one entry per chat, and leaves cron to the server inbox', () => {
    const rows = [row('a', 'work'), { ...row('cron-id', 'work'), source: 'cron' }]
    const approvals = [{ id: 'a', owner }, { id: 'other', owner: { ...owner, profile: 'default' } }, { id: 'unowned' }]
    expect(selectInboxActivity(owner, 'host', rows, approvals)).toEqual([
      { kind: 'approval', id: 'a', title: 'a', at: 42 }
    ])
  })
})
