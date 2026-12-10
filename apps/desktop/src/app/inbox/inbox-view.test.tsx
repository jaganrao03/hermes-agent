import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { atom } from 'nanostores'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'

import { I18nProvider } from '@/i18n'
import type * as Gateway from '@/store/gateway'
import { requestGatewayForAgent } from '@/store/gateway'
import { _resetInboxForTests } from '@/store/inbox'
import { $activeGatewayProfile } from '@/store/profile'
import { clearApprovalRequest, setApprovalRequest } from '@/store/prompts'
import { $sessionResumeRequest, $sessions } from '@/store/session'
import { providePortalPresentation } from '@/store/shell-presentation'
import type { SessionInfo } from '@/types/hermes'

import { CRON_ROUTE } from '../routes'

import { InboxView } from './index'

// The gateway answers `inbox.list` with nothing filed: the empty state under test.
vi.mock('@/store/gateway', async importActual => ({
  ...(await importActual<typeof Gateway>()),
  requestGatewayForAgent: vi.fn(async () => ({ items: [], unread_count: 0 }))
}))

afterEach(() => {
  cleanup()
  providePortalPresentation(atom(false))
  $sessions.set([])
  clearApprovalRequest()
  $activeGatewayProfile.set('default')
  _resetInboxForTests()
  vi.mocked(requestGatewayForAgent).mockReset().mockResolvedValue({ items: [], unread_count: 0 })
})

function Where() {
  return <output aria-label="path">{useLocation().pathname}</output>
}

async function renderInbox(redesign: boolean) {
  providePortalPresentation(atom(redesign))
  render(
    <MemoryRouter initialEntries={['/inbox']}>
      <I18nProvider configClient={null} initialLocale="en">
        <InboxView />
        <Where />
      </I18nProvider>
    </MemoryRouter>
  )
  await act(async () => {})
}

it('says which routine results land here and where to check the rest', async () => {
  await renderInbox(true)

  expect(screen.getByText('No results yet')).toBeTruthy()
  expect(
    screen.getByText(
      "Unread replies, scheduled reports, and pending approvals for this profile appear here."
    )
  ).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: 'Routines' }))
  expect(screen.getByLabelText('path').textContent).toBe(CRON_ROUTE)
})

it('gives the classic shell the same correction in its own words', async () => {
  await renderInbox(false)

  expect(
    screen.getByText(
      "Unread replies, scheduled reports, and pending approvals for this profile appear here."
    )
  ).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Scheduled jobs' })).toBeTruthy()
})

it('combines replies, approvals and scheduled reports, then opens the scoped chat', async () => {
  const row = (id: string, title: string, profile: string) =>
    ({ id, title, profile, last_active: 42, source: 'gui', unread: true }) as SessionInfo
  $sessions.set([row('reply', 'My reply', 'default'), row('foreign', 'Other profile reply', 'other')])
  setApprovalRequest({
    sessionId: 'approval',
    command: 'synthetic action',
    description: 'fixture',
    owner: { connectionId: null, profile: 'default' }
  })
  setApprovalRequest({
    sessionId: 'foreign',
    command: 'synthetic action',
    description: 'fixture',
    owner: { connectionId: 'other-gateway', profile: 'default' }
  })
  vi.mocked(requestGatewayForAgent).mockResolvedValue({
    items: [{
      delivered_at: 41,
      job_id: 'sample-job',
      job_name: 'Nightly summary',
      preview: 'A scoped report',
      running: false,
      session_id: 'report',
      unread: true
    }],
    unread_count: 1
  })

  await renderInbox(true)

  expect(screen.getByText('Reply ready')).toBeTruthy()
  expect(screen.getByRole('button', { name: /Approval needed/ })).toBeTruthy()
  expect(screen.getByText('Nightly summary')).toBeTruthy()
  expect(screen.queryByText('Other profile reply')).toBeNull()
  expect(screen.getAllByRole('button', { name: /Approval needed/ })).toHaveLength(1)

  fireEvent.click(screen.getByRole('button', { name: /My reply/ }))
  expect($sessionResumeRequest.get()).toMatchObject({
    ownerRoute: { connectionId: 'local', profile: 'default' },
    sessionId: 'reply'
  })
  expect(screen.getByLabelText('path').textContent).not.toBe('/inbox')
})
