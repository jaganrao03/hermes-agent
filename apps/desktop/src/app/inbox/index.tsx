import { useStore } from '@nanostores/react'
import type * as React from 'react'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'

import { TitlebarIcon } from '@/app/shell/titlebar-icon'
import { PageLoader } from '@/components/page-loader'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { ErrorState } from '@/components/ui/error-state'
import { RowButton } from '@/components/ui/row-button'
import { Tip } from '@/components/ui/tooltip'
import { useI18n } from '@/i18n'
import { enInbox } from '@/i18n/en_inbox'
import { MINUTE, relativeTime } from '@/lib/time'
import { cn } from '@/lib/utils'
import { $activeConnectionId } from '@/store/connections'
import {
  $inboxAvailable,
  $inboxItems,
  $inboxLoaded,
  $inboxLoadError,
  type InboxItem,
  markInboxItemRead,
  refreshInbox
} from '@/store/inbox'
import { $inboxActivity } from '@/store/inbox-activity'
import { notifyError } from '@/store/notifications'
import { $activeGatewayProfile, normalizeProfileKey } from '@/store/profile'
import { forgetSessionOwnerHintsForSession, requestSessionResume } from '@/store/session'
import { canOpenSessionOwner } from '@/store/session-owner-open'
import type { SessionInfo } from '@/types/hermes'

import { openCronRun } from '../cron/open-cron-run'
import { useRefreshHotkey } from '../hooks/use-refresh-hotkey'
import { openSession } from '../open-session'
import { PageSearchShell } from '../page-search-shell'
import { CRON_ROUTE } from '../routes'

type InboxRun = Pick<SessionInfo, 'ended_at' | 'id' | 'last_active' | 'profile' | 'scheduler_owned' | 'source'>

type InboxViewProps = React.ComponentProps<'section'>

/** The SessionInfo-shaped row `openCronRun` judges. A finished item is closed
 *  (writable: the first reply continues it). A running item is open and NOT
 *  scheduler-owned, which `isResumableCronRun` reads as view-only: the server
 *  converts only a finished item, so a live composer would just fail on send. */
export function inboxRun(item: InboxItem, profile: string): InboxRun {
  return {
    ended_at: item.running ? null : item.delivered_at,
    id: item.session_id,
    last_active: item.delivered_at,
    profile,
    scheduler_owned: false,
    source: 'cron'
  }
}

function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), MINUTE)

    return () => window.clearInterval(id)
  }, [])

  return now
}

export function InboxView(props: InboxViewProps) {
  const { locale, t } = useI18n()
  const navigate = useNavigate()
  const copy = t.inbox
  const reports = useStore($inboxItems)
  const activity = useStore($inboxActivity)
  const available = useStore($inboxAvailable)
  const connectionId = useStore($activeConnectionId)
  const items = [
    ...reports.map(report => ({ at: report.delivered_at, report })),
    ...activity.map(entry => ({ at: entry.at, entry }))
  ].sort((a, b) => (b.at ?? 0) - (a.at ?? 0))
  const loaded = useStore($inboxLoaded)
  const loadError = useStore($inboxLoadError)
  const profile = useStore($activeGatewayProfile)
  const now = useMinuteClock()
  const [refreshing, setRefreshing] = useState(false)

  const refresh = async () => {
    setRefreshing(true)

    try {
      await refreshInbox()
    } finally {
      setRefreshing(false)
    }
  }

  useRefreshHotkey(() => void refresh())

  useEffect(() => {
    void refreshInbox()
  }, [])

  // The sidebar's door for an untagged (active-profile) row: an explicit
  // resume, then focus it wherever it already is or load it into main.
  const scopeIsActive = () =>
    ($activeConnectionId.get() || 'local') === (connectionId || 'local') &&
    normalizeProfileKey($activeGatewayProfile.get()) === normalizeProfileKey(profile)

  const open = (item: InboxItem) => {
    if (!scopeIsActive()) {
      return
    }

    openCronRun(inboxRun(item, profile), id => {
      forgetSessionOwnerHintsForSession(id)
      requestSessionResume(id)
      openSession(id, navigate)
    })

    if (item.unread) {
      markInboxItemRead(item.session_id).catch(error => notifyError(error, copy.markReadFailed))
    }
  }

  return (
    <PageSearchShell
      {...props}
      searchHidden={items.length === 0}
      searchTrailingAction={
        <Tip label={refreshing ? copy.refreshing : copy.refresh}>
          <Button
            aria-label={refreshing ? copy.refreshing : copy.refresh}
            className="text-(--ui-text-tertiary) hover:bg-(--chrome-action-hover) hover:text-foreground"
            disabled={refreshing}
            onClick={() => void refresh()}
            size="icon-titlebar"
            variant="ghost"
          >
            {refreshing ? <TitlebarIcon name="loading" spinning /> : <TitlebarIcon name="refresh" />}
          </Button>
        </Tip>
      }
      tabs={[{ id: 'all', label: copy.title, meta: loaded || items.length ? items.length : null }]}
    >
      {items.length === 0 && !loaded && loadError ? (
        <div className="grid h-full place-items-center px-6">
          <ErrorState title={copy.loadFailed}>
            <Button disabled={refreshing} onClick={() => void refresh()} size="sm" variant="outline">
              {t.common.retry}
            </Button>
          </ErrorState>
        </div>
      ) : items.length === 0 && !loaded && available ? (
        <PageLoader label={copy.loading} />
      ) : items.length === 0 ? (
        // A page surface, like the sibling pages' empty states: the redesign caps the line width there.
        <div className="grid h-full place-items-center px-6" data-page-surface="">
          <EmptyState
            action={
              <Button onClick={() => navigate(CRON_ROUTE)} size="sm" variant="outline">
                {t.sidebar.nav.cron}
              </Button>
            }
            description={copy.activityEmpty ?? enInbox.activityEmpty}
            title={copy.emptyTitle}
          />
        </div>
      ) : (
        <div className="h-full overflow-y-auto [scrollbar-gutter:stable]">
          <ul className="mx-auto flex max-w-3xl flex-col gap-px px-3 pb-2">
            {items.map(row => {
              if ('entry' in row) {
                const { entry } = row
                const label =
                  entry.kind === 'approval'
                    ? (copy.approvalPending ?? enInbox.approvalPending)
                    : (copy.replyReady ?? enInbox.replyReady)

                return (
                  <li key={`activity:${entry.id}`}>
                    <RowButton
                      className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left hover:bg-(--chrome-action-hover)"
                      onClick={() => {
                        const ownerRoute = {
                          connectionId: connectionId || 'local',
                          profile: normalizeProfileKey(profile)
                        }
                        // A scope switch may have been published before React repaints this row.
                        if (!scopeIsActive() || !canOpenSessionOwner(entry.id, ownerRoute)) {
                          return
                        }

                        requestSessionResume(entry.id, ownerRoute)
                        openSession(entry.id, navigate, 'in-place', { workspaceMode: 'sessions', ownerRoute })
                      }}
                    >
                      <Badge size="xs" variant={entry.kind === 'approval' ? 'warn' : 'default'}>
                        {label}
                      </Badge>
                      <span className="min-w-0 flex-1 truncate text-[0.8125rem]">{entry.title || label}</span>
                      {entry.at !== undefined && (
                        <span className="shrink-0 text-[0.6875rem] text-(--ui-text-tertiary)">
                          {relativeTime(entry.at * 1000, now, locale)}
                        </span>
                      )}
                    </RowButton>
                  </li>
                )
              }

              const item = row.report

              return (
                <li key={`report:${item.session_id}`}>
                  <RowButton
                    className="flex w-full items-start gap-2.5 rounded-md px-2.5 py-2 text-left hover:bg-(--chrome-action-hover) focus-visible:bg-(--chrome-action-hover) focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring/40"
                    onClick={() => open(item)}
                  >
                    <span
                      aria-label={item.unread ? copy.unread : undefined}
                      className={cn(
                        'mt-1.5 size-1.5 shrink-0 rounded-full',
                        item.unread ? 'bg-(--ui-success)' : 'bg-transparent'
                      )}
                      role={item.unread ? 'status' : undefined}
                    />
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="flex min-w-0 items-center gap-2">
                        <span
                          className={cn(
                            'min-w-0 truncate text-[0.8125rem]',
                            item.unread ? 'font-semibold text-foreground' : 'font-medium text-(--ui-text-secondary)'
                          )}
                        >
                          {item.job_name}
                        </span>
                        <Badge size="xs" variant="default">
                          {copy.routineReport ?? enInbox.routineReport}
                        </Badge>
                        {item.running && (
                          <Badge size="xs" variant="warn">
                            {copy.running}
                          </Badge>
                        )}
                        <span className="ml-auto shrink-0 text-[0.6875rem] text-(--ui-text-tertiary) tabular-nums">
                          {relativeTime(item.delivered_at * 1000, now, locale)}
                        </span>
                      </span>
                      <span className="line-clamp-2 text-xs leading-relaxed text-(--ui-text-tertiary)">
                        {item.preview || copy.noPreview}
                      </span>
                    </span>
                  </RowButton>
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </PageSearchShell>
  )
}
