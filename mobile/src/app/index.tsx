import { useMemo, useState } from 'react'
import { RefreshControl, ScrollView, View } from 'react-native'
import { router } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Text } from '../ui/Text'
import { useApp, useConnection } from '../state/AppContext'
import { useAndroidUpdate } from '../state/AndroidUpdateContext'
import { useDashboard } from '../state/DashboardContext'
import { isH5, reconnectH5 } from '../state/h5'
import { groupDashboard, type DashboardRow } from '../core/dashboard'
import {
  isWorktreeSession,
  pickPrimaryMainWorkspaceSession,
  resolveProjectMainGitPrStatus,
  selectSessionGitPrStatusesForFlatList,
} from '../core/gitPr'
import { useGitPrStatuses } from '../core/useGitPrStatuses'
import { EmptyState, Icon, InlineError, Loading, ScreenView, useColors } from '../ui/kit'
import { Logo } from '../ui/Logo'
import { canStartTask, hostLink, projectsOf } from '../ui/home/homeModel'
import {
  applyFilter,
  filterOptions,
  homeCounts,
  looseRows,
  projectGroups,
  recentRows,
  resolveFilter,
  type HomeFilter,
} from '../ui/home/homeList'
import { HomeSearch } from '../ui/home/HomeSearch'
import { ComputerCard } from '../ui/home/ComputerCard'
import { useHostCardInfo } from '../ui/home/useHostCardInfo'
import { Welcome } from '../ui/home/Welcome'
import {
  FilterPills,
  FloatButton,
  FloatingComposer,
  MoreSessions,
  OfflineRow,
  ProjectHeader,
  ProjectSessionRow,
  RecentRow,
  SectionTitle,
} from '../ui/home/LightRows'
import { useBackgroundCounts } from '../ui/home/useBackgroundCounts'

const projectPage = 6
const offlineRecent = 5

export default function Home() {
  const colors = useColors()
  const insets = useSafeAreaInsets()
  const { ready, error: storageError } = useApp()
  const { viewModel: updateViewModel } = useAndroidUpdate()
  const { host, client, error: credentialError, credentialIssue } = useConnection()
  const { snapshot, loading, fresh, error, failure, refresh } = useDashboard()
  const [searching, setSearching] = useState(false)
  // 状态筛选、项目展开都只在内存里，并且跟着电脑走：换电脑后回到默认。
  const [view, setView] = useState<{
    hostId: string
    filter: HomeFilter
    expanded: Record<string, boolean>
    shown: Record<string, number>
  } | null>(null)
  const mine = view && view.hostId === host?.id ? view : null
  const expanded = useMemo(() => mine?.expanded ?? {}, [mine])
  const shown = useMemo(() => mine?.shown ?? {}, [mine])
  const link = hostLink({ host, fresh, failure, credentialError, credentialIssue })
  // 电脑卡状态行的模型名 / 配对到期：只在电脑连得上时读。
  const cardInfo = useHostCardInfo(link === 'online' || link === 'slow')

  const grouped = useMemo(
    () => groupDashboard(snapshot?.sessions ?? [], snapshot?.activity ?? []),
    [snapshot]
  )
  const all = useMemo(
    () =>
      [...grouped.waiting, ...grouped.running, ...grouped.settled].sort((a, b) =>
        b.session.modifiedAt.localeCompare(a.session.modifiedAt)
      ),
    [grouped]
  )
  const projects = useMemo(() => projectsOf(all), [all])
  const counts = useMemo(() => homeCounts(all), [all])
  const filter = resolveFilter(mine?.filter ?? 'all', counts)
  const rows = useMemo(() => applyFilter(all, filter), [all, filter])
  const recent = useMemo(() => recentRows(rows), [rows])
  const groups = useMemo(() => projectGroups(rows, expanded, new Set(recent)), [rows, expanded, recent])
  const loose = useMemo(() => looseRows(rows, new Set(recent)), [rows, recent])
  const background = useBackgroundCounts(
    grouped.running.map((row) => row.session.id),
    link === 'online' && !searching
  )
  const patch = (next: Partial<NonNullable<typeof view>>) =>
    host &&
    setView({
      hostId: host.id,
      filter,
      expanded,
      shown,
      ...next,
    })

  const open = (row: DashboardRow, params: Record<string, string> = {}) =>
    host &&
    router.push({
      pathname: '/chat/[id]',
      params: { id: row.session.id, host: host.id, ...params },
    })
  // dir 是新任务页已有的参数：带上就把工作目录预选为这个项目。
  const newTask = (dir?: string) =>
    host &&
    router.push({
      pathname: '/new',
      params: { host: host.id, ...(dir ? { dir } : {}) },
    })
  const disconnected = link === 'offline' || link === 'unauthorized'
  const canStart = canStartTask(link)
  const runningSessionIds = useMemo(
    () =>
      new Set(
        all
          .filter((row) => row.activity?.activityState === 'running')
          .map((row) => row.session.id),
      ),
    [all],
  )
  const visibleGitPrSessionIds = useMemo(() => {
    if (disconnected || searching) return []
    const ids: string[] = recent.map((row) => row.session.id)
    for (const group of groups) {
      const primaryMain = pickPrimaryMainWorkspaceSession(group.rows.map((row) => row.session))
      if (primaryMain) ids.push(primaryMain.id)
      if (!group.expanded || !group.expandable) continue
      const limit = shown[group.key] ?? projectPage
      for (const row of group.rows.slice(0, limit)) ids.push(row.session.id)
    }
    for (const row of loose) ids.push(row.session.id)
    return ids
  }, [disconnected, searching, recent, groups, shown, loose])
  const gitPr = useGitPrStatuses(
    disconnected || searching ? null : client,
    host?.id ?? null,
    visibleGitPrSessionIds,
  )
  const recentGitPrStatuses = useMemo(
    () =>
      selectSessionGitPrStatusesForFlatList(
        recent.map((row) => row.session),
        gitPr.statuses,
        { runningSessionIds },
      ),
    [gitPr.statuses, recent, runningSessionIds],
  )
  const looseGitPrStatuses = useMemo(
    () =>
      selectSessionGitPrStatusesForFlatList(
        loose.map((row) => row.session),
        gitPr.statuses,
        { runningSessionIds },
      ),
    [gitPr.statuses, loose, runningSessionIds],
  )
  const projectMainGitPrByKey = useMemo(() => {
    const map = new Map<string, ReturnType<typeof resolveProjectMainGitPrStatus>>()
    for (const group of groups) {
      map.set(
        group.key,
        resolveProjectMainGitPrStatus(
          group.rows.map((row) => row.session),
          gitPr.statuses,
          { projectWorkDir: group.dir, runningSessionIds },
        ),
      )
    }
    return map
  }, [gitPr.statuses, groups, runningSessionIds])

  if (searching && host)
    return (
      <ScreenView>
        <HomeSearch
          rows={all}
          projects={projects}
          initialProject={null}
          onCancel={() => setSearching(false)}
          onOpen={(row) => open(row)}
        />
      </ScreenView>
    )

  // 还没有电脑：整页是欢迎页，没有顶栏（≡ 和搜索在没有电脑时哪里也去不了）。
  if (ready && !host)
    return (
      <ScreenView>
        <Welcome
          error={storageError}
          onScan={() => router.push('/connect')}
          onManual={() => router.push({ pathname: '/connect', params: { mode: 'manual' } })}
        />
      </ScreenView>
    )

  return (
    <View style={{ flex: 1 }}>
      <ScreenView>
        <View
          style={{
            height: 44,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 10,
            paddingHorizontal: 16,
          }}
        >
          {/* 品牌只是标识，不可点；设置在右侧。 */}
          <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 9 }}>
            <Logo size={35} />
            <Text
              accessibilityRole="header"
              style={{ fontSize: 20, lineHeight: 24, fontWeight: '700', letterSpacing: -0.2, color: colors.ink }}
            >
              cc-haha
            </Text>
          </View>
          <FloatButton
            label="搜索任务或项目"
            disabled={!host || disconnected}
            onPress={() => setSearching(true)}
          >
            <Icon name="search" size={20} color={colors.ink} strokeWidth={2} />
          </FloatButton>
          <FloatButton
            label={
              updateViewModel?.homeDot
                ? `设置${updateViewModel.homeDot.accessibilitySuffix}`
                : '设置'
            }
            dotColor={
              updateViewModel?.homeDot
                ? updateViewModel.homeDot.tone === 'ok'
                  ? colors.ok
                  : colors.run
                : undefined
            }
            onPress={() => router.push('/settings')}
          >
            <Icon name="settings" size={21} color={colors.ink} strokeWidth={1.9} />
          </FloatButton>
        </View>
        <ScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{
            paddingHorizontal: 16,
            paddingTop: 14,
            paddingBottom: 96 + Math.max(insets.bottom, 12),
            flexGrow: 1,
          }}
          refreshControl={
            host ? (
              <RefreshControl
                refreshing={loading}
                onRefresh={() => {
                  void refresh()
                  gitPr.refresh(true)
                }}
                tintColor={colors.ink3}
              />
            ) : undefined
          }
        >
          {host ? (
            <View style={{ marginBottom: 14 }}>
              <ComputerCard
                name={host.name}
                host={host}
                link={link}
                lastSyncedAt={snapshot?.checkedAt}
                model={cardInfo?.model}
                expiresAt={cardInfo?.expiresAt}
                onOpen={() =>
                  router.push({ pathname: '/computer', params: { host: host.id } })
                }
                onSwitch={isH5 ? undefined : () => router.push('/hosts')}
                onReconnect={() => void refresh()}
                onRepair={() => (isH5 ? reconnectH5(host.auth === 'remote') : router.push('/connect'))}
              />
            </View>
          ) : null}
          {!ready || !host ? (
            <Loading />
          ) : (
            <>
              <InlineError
                text={storageError || credentialError || (link === 'failed' ? error : '')}
                style={{ marginBottom: 12 }}
              />
              {disconnected ? (
                <>
                  {all.length ? (
                    <View style={{ opacity: 0.72 }}>
                      <SectionTitle>断开前的状态</SectionTitle>
                      {[
                        ...grouped.waiting,
                        ...grouped.running,
                        ...grouped.settled.slice(0, offlineRecent),
                      ].map((row) => (
                        <OfflineRow key={row.session.id} row={row} />
                      ))}
                    </View>
                  ) : null}
                </>
              ) : !snapshot ? (
                <Loading />
              ) : !all.length ? (
                <EmptyState
                  icon="compose"
                  title="还没有任务"
                  detail="把下一件事交给电脑，在这里看它的进展。"
                />
              ) : (
                <>
                  {filterOptions(counts).length > 1 ? (
                    <FilterPills
                      options={filterOptions(counts)}
                      value={filter}
                      onChange={(value) => patch({ filter: value })}
                    />
                  ) : null}
                  <SectionTitle>最近</SectionTitle>
                  {recent.map((row) => (
                    <RecentRow
                      key={row.session.id}
                      row={row}
                      background={background[row.session.id]}
                      gitPr={recentGitPrStatuses[row.session.id]}
                      onPress={() => open(row)}
                    />
                  ))}
                  {groups.length || loose.length ? <SectionTitle bottom={4}>项目</SectionTitle> : null}
                  {groups.map((group) => {
                    const limit = shown[group.key] ?? projectPage
                    const projectMainGitPr = projectMainGitPrByKey.get(group.key) ?? null
                    return (
                      <View key={group.key}>
                        <ProjectHeader
                          group={group}
                          gitPr={projectMainGitPr?.status ?? null}
                          canStart={canStart}
                          onToggle={() =>
                            patch({ expanded: { ...expanded, [group.key]: !group.expanded } })
                          }
                          onNewTask={() => newTask(group.dir)}
                        />
                        {group.expanded && group.expandable ? (
                          <>
                            {group.rows.slice(0, limit).map((row) => (
                              <ProjectSessionRow
                                key={row.session.id}
                                row={row}
                                gitPr={isWorktreeSession(row.session) ? gitPr.statuses[row.session.id] : undefined}
                                onPress={() => open(row)}
                              />
                            ))}
                            {group.rows.length > limit ? (
                              <MoreSessions
                                count={group.rows.length - limit}
                                onPress={() =>
                                  patch({ shown: { ...shown, [group.key]: limit + 20 } })
                                }
                              />
                            ) : null}
                          </>
                        ) : null}
                      </View>
                    )
                  })}
                  {loose.length ? (
                    <>
                      <SectionTitle>其他</SectionTitle>
                      {loose.map((row) => (
                        <RecentRow
                          key={row.session.id}
                          row={row}
                          background={background[row.session.id]}
                          gitPr={looseGitPrStatuses[row.session.id]}
                          onPress={() => open(row)}
                        />
                      ))}
                    </>
                  ) : null}
                </>
              )}
            </>
          )}
        </ScrollView>
        {host ? (
          <FloatingComposer disabled={!canStart} onPress={() => newTask()} />
        ) : null}
      </ScreenView>
    </View>
  )
}
