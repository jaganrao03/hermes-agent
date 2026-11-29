import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import type { HermesGateway } from '@/hermes'
import { I18nProvider } from '@/i18n/context'
import { en } from '@/i18n/en'
import { $queuedPromptsBySession, enqueueQueuedPrompt, getQueuedPrompts } from '@/store/composer-queue'
import { reconcilePendingSubmissions } from '@/store/pending-submissions'

import { renderComposerQueueSlot } from './queue-slot'

afterEach(() => { cleanup(); $queuedPromptsBySession.set({}); localStorage.clear() })

function renderSlot(
  request = vi.fn(async () => ({})),
  overrides: Partial<Parameters<typeof renderComposerQueueSlot>[0]> = {}
) {
  const inputs = {
    activeQueueSessionKey: 'stored',
    beginQueuedEdit: vi.fn(),
    busy: true,
    drainNextQueued: vi.fn(async () => undefined),
    exitQueuedEdit: vi.fn(),
    gateway: { request } as unknown as HermesGateway,
    queueEdit: null,
    queueParked: false,
    queuedPrompts: getQueuedPrompts('stored'),
    sendQueuedNow: vi.fn(),
    sessionId: 'runtime-1',
    steerQueuedNow: vi.fn(),
    t: en,
    ...overrides
  }

  render(
    <I18nProvider configClient={{ getConfig: async () => ({}), saveConfig: async () => ({ ok: true }) }}>
      {renderComposerQueueSlot(inputs)}
    </I18nProvider>
  )

  return inputs
}

async function expand() {
  fireEvent.click(await screen.findByRole('button', { name: /queued/i }))
}

function rowButtons(text: string) {
  let row: HTMLElement | null = screen.getByText(text)

  while (row && !row.querySelector(`[aria-label="${en.composer.queueDelete}"]`)) {
    row = row.parentElement
  }

  return within(row as HTMLElement)
}

const labels = (row: ReturnType<typeof within>) =>
  row
    .queryAllByRole('button')
    .map((button: HTMLElement) => button.getAttribute('aria-label'))
    .filter(Boolean)

it('Delete on a server-queued card cancels its admission at the authority', async () => {
  reconcilePendingSubmissions('stored', [{ admission_id: 'adm-1', status: 'queued', user: 'later please' }])
  const request = vi.fn(async () => ({ admission_id: 'adm-1', status: 'terminal', outcome: 'cancelled' }))
  renderSlot(request)

  fireEvent.click(await screen.findByRole('button', { name: /queued/i }))
  fireEvent.click(screen.getByRole('button', { name: en.composer.queueDelete }))

  await vi.waitFor(() => expect(request).toHaveBeenCalledWith('prompt.cancel', { session_id: 'runtime-1', admission_id: 'adm-1' }))
})

it('a server-queued card shows the Steer and Edit its owner serves, and never Next (RT-35)', async () => {
  reconcilePendingSubmissions('stored', [
    { admission_id: 'adm-1', status: 'queued', user: 'later please', controls: ['steer', 'replace'] }
  ])
  enqueueQueuedPrompt('stored', { text: 'local words', attachments: [] })
  renderSlot()

  await expand()
  expect(labels(rowButtons('later please')).sort()).toEqual(
    [en.composer.queueDelete, en.composer.queueEdit, en.composer.queueSteer].sort()
  )
  // The local row keeps its own controls, Next included.
  expect(labels(rowButtons('local words'))).toContain(en.composer.queueSendNext)
})

it('a server-queued card from an owner without the queued-row verbs keeps only Delete', async () => {
  reconcilePendingSubmissions('stored', [{ admission_id: 'adm-1', status: 'queued', user: 'later please' }])
  renderSlot()
  await expand()

  expect(labels(rowButtons('later please'))).toEqual([en.composer.queueDelete])
})

it('Steer on a server-queued card asks the authority to steer that admission', async () => {
  reconcilePendingSubmissions('stored', [
    { admission_id: 'adm-1', status: 'queued', user: 'later please', controls: ['steer', 'replace'] }
  ])
  const request = vi.fn(async () => ({ admission_id: 'adm-1', status: 'terminal', outcome: 'steered' }))
  const inputs = renderSlot(request)
  await expand()

  fireEvent.click(rowButtons('later please').getByRole('button', { name: en.composer.queueSteer }))

  await vi.waitFor(() =>
    expect(request).toHaveBeenCalledWith('prompt.steer_queued', { session_id: 'runtime-1', admission_id: 'adm-1' })
  )
  expect(inputs.steerQueuedNow).not.toHaveBeenCalled()
})

it('Edit on a server-queued card opens it in the composer', async () => {
  reconcilePendingSubmissions('stored', [
    { admission_id: 'adm-1', status: 'queued', user: 'later please', controls: ['steer', 'replace'] }
  ])
  const inputs = renderSlot()
  await expand()

  fireEvent.click(rowButtons('later please').getByRole('button', { name: en.composer.queueEdit }))

  expect(inputs.beginQueuedEdit).toHaveBeenCalledWith(expect.objectContaining({ id: 'adm-1', serverStatus: 'queued' }))
})

// Header verbs: the whole queue at once, reachable collapsed and at finger size.
const headerSteer = () => screen.queryByRole('button', { name: en.composer.queueSteerAll })
const headerSend = () => screen.queryByRole('button', { name: en.composer.queueSendAll })

it('the header offers Steer and Send now while a turn runs, without expanding the queue', async () => {
  enqueueQueuedPrompt('stored', { text: 'first words', attachments: [] })
  enqueueQueuedPrompt('stored', { text: 'second words', attachments: [] })
  renderSlot()

  expect(headerSteer()).not.toBeNull()
  expect(headerSend()).not.toBeNull()
})

it('the header verbs are absent when idle: the queue drains by itself', async () => {
  enqueueQueuedPrompt('stored', { text: 'first words', attachments: [] })
  renderSlot(undefined, { busy: false })

  expect(headerSteer()).toBeNull()
  expect(headerSend()).toBeNull()
})

it('header Steer hands every queued row to the live turn, oldest first', async () => {
  const first = enqueueQueuedPrompt('stored', { text: 'first words', attachments: [] })
  const second = enqueueQueuedPrompt('stored', { text: 'second words', attachments: [] })
  const order: string[] = []
  const steerQueuedNow = vi.fn(async (id: string) => (order.push(id), true))
  renderSlot(undefined, { steerQueuedNow })

  fireEvent.click(headerSteer() as HTMLElement)

  await vi.waitFor(() => expect(steerQueuedNow).toHaveBeenCalledTimes(2))
  expect(order).toEqual([first?.id, second?.id])
})

it('header Steer stops at the first refusal so a later row never overtakes an earlier one', async () => {
  enqueueQueuedPrompt('stored', { text: 'first words', attachments: [] })
  enqueueQueuedPrompt('stored', { text: 'second words', attachments: [] })
  const steerQueuedNow = vi.fn(async () => false)
  renderSlot(undefined, { steerQueuedNow })

  fireEvent.click(headerSteer() as HTMLElement)

  await vi.waitFor(() => expect(steerQueuedNow).toHaveBeenCalledTimes(1))
  await Promise.resolve()
  expect(steerQueuedNow).toHaveBeenCalledTimes(1)
})

it('header Steer is hidden when no queued row can be carried by a steer', async () => {
  enqueueQueuedPrompt('stored', { text: 'with a file', attachments: [{ id: 'a', kind: 'file', label: 'a.txt', path: '/a.txt' } as never] })
  renderSlot()

  expect(headerSteer()).toBeNull()
  // Send now still reaches it: an interrupt carries anything.
  expect(headerSend()).not.toBeNull()
})

it('header Steer sends server rows through the authority and skips rows its owner cannot steer', async () => {
  reconcilePendingSubmissions('stored', [
    { admission_id: 'adm-1', status: 'queued', user: 'later please', controls: ['steer', 'replace'] }
  ])
  const request = vi.fn(async () => ({ admission_id: 'adm-1', status: 'terminal', outcome: 'steered' }))
  const inputs = renderSlot(request)

  fireEvent.click(headerSteer() as HTMLElement)

  await vi.waitFor(() =>
    expect(request).toHaveBeenCalledWith('prompt.steer_queued', { session_id: 'runtime-1', admission_id: 'adm-1' })
  )
  expect(inputs.steerQueuedNow).not.toHaveBeenCalled()
})

it('header Send now interrupts once, promoting the head of the queue', async () => {
  const first = enqueueQueuedPrompt('stored', { text: 'first words', attachments: [] })
  enqueueQueuedPrompt('stored', { text: 'second words', attachments: [] })
  const inputs = renderSlot()

  fireEvent.click(headerSend() as HTMLElement)

  expect(inputs.sendQueuedNow).toHaveBeenCalledTimes(1)
  expect(inputs.sendQueuedNow).toHaveBeenCalledWith(first?.id)
})
