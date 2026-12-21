import { useEffect, useRef } from 'react'
import { AppState, Platform } from 'react-native'
import { router, useRootNavigationState } from 'expo-router'
import * as Notifications from 'expo-notifications'
import { channelTriggerFor } from './channelIds'
import { ensureNotificationChannel } from './notificationChannel'
import { notificationPresentation } from './notificationPresentation'
import { usePushRegistration } from './PushRegistrationContext'
import { useApp } from './AppContext'
import { usePreferences } from './PreferencesContext'
import { useDashboard } from './DashboardContext'
import {
  hostUrlUpdate,
  notificationRequestData,
  routeNotificationResponse,
} from '../core/notifications'
import { NotificationFallback } from '../core/notificationFallback'
import { foregroundTransitions } from '../core/appVisibility'
import { verifyHostUrlUpdate } from '../core/hostRelocator'
import type { Host } from '../core/types'

function notificationDate(notification: Pick<Notifications.Notification, 'date'>): number {
  return typeof notification.date === 'number' && Number.isFinite(notification.date) ? notification.date : 0
}

/**
 * Applies a computer's new-address notification (verified with that computer's
 * credential) and clears it from the notification center once it is handled.
 * Notifications older than the latest already-applied one for the same host are
 * dismissed without regressing the host's URL.
 */
async function applyHostUrlNotification(
  notification: Pick<Notifications.Notification, 'date' | 'request'>,
  target: { hosts: readonly Host[]; credential(id: string): Promise<string | null>; relocate(id: string, url: string): Promise<void> },
  appliedDates: Map<string, number>,
) {
  const update = hostUrlUpdate(notification.request)
  if (!update) return
  const verified = await verifyHostUrlUpdate(update, target).catch(() => null)
  if (!verified) return
  const date = notificationDate(notification)
  const latestDate = appliedDates.get(verified.host.id)
  if (latestDate === undefined || date >= latestDate) {
    try {
      if (verified.url !== verified.host.url) {
        await target.relocate(verified.host.id, verified.url)
      }
    } catch {
      return
    }
    appliedDates.set(verified.host.id, date)
  }
  await Notifications.dismissNotificationAsync(notification.request.identifier).catch(() => {})
}

/** System buttons always open the app and revalidate the exact pending request. */
export function NotificationBridge() {
  const { registry, ready, credential, relocate } = useApp()
  const navigation = useRootNavigationState()
  const {
    preferences,
    ready: preferencesReady,
    error: preferencesError,
  } = usePreferences()
  const { snapshot, fresh } = useDashboard()
  const push = usePushRegistration(snapshot?.hostId)
  const fallback = useRef(new NotificationFallback())
  const handled = useRef(new Set<string>())
  const hostsRef = useRef(registry.hosts)
  const appliedHostUrlDate = useRef(new Map<string, number>())
  const hostUrlQueue = useRef(Promise.resolve())
  useEffect(() => {
    hostsRef.current = registry.hosts
  }, [registry.hosts])
  useEffect(() => {
    if (Platform.OS === 'web') return
    Notifications.setNotificationHandler({
      handleNotification: async (notification) =>
        notificationPresentation(
          AppState.currentState === 'active',
          notificationRequestData(notification.request) ?? notification.request.content.data
        ),
    })
    void Promise.all([
      Notifications.setNotificationCategoryAsync('cchahaTool', [
        {
          identifier: 'deny',
          buttonTitle: '拒绝',
          options: {
            opensAppToForeground: true,
            isAuthenticationRequired: true,
          },
        },
        {
          identifier: 'allow',
          buttonTitle: '允许',
          options: {
            opensAppToForeground: true,
            isAuthenticationRequired: true,
          },
        },
      ]),
      Notifications.setNotificationCategoryAsync('cchahaDecision', [
        {
          identifier: 'open',
          buttonTitle: '查看并处理',
          options: { opensAppToForeground: true },
        },
      ]),
      Notifications.setNotificationCategoryAsync('cchahaResult', [
        {
          identifier: 'open',
          buttonTitle: '查看结果',
          options: { opensAppToForeground: true },
        },
      ]),
      ensureNotificationChannel(),
    ]).catch(() => {})
  }, [])
  useEffect(() => {
    if (Platform.OS === 'web' || !ready || !navigation?.key) return
    let active = true
    const hostIds = new Set(registry.hosts.map((host) => host.id))
    function respond(response: Notifications.NotificationResponse | null) {
      if (!active || !response) return
      const request = response.notification.request
      if (hostUrlUpdate(request)) {
        // A computer's new address is applied, never opened like a chat.
        const key = `${request.identifier}:${response.actionIdentifier}`
        if (!handled.current.has(key)) {
          handled.current.add(key)
          const notification = response.notification
          hostUrlQueue.current = hostUrlQueue.current.then(() =>
            applyHostUrlNotification(
              notification,
              { hosts: hostsRef.current, credential, relocate },
              appliedHostUrlDate.current,
            )
          )
        }
        Notifications.clearLastNotificationResponse()
        return
      }
      const routed = routeNotificationResponse(response, {
        ready: true,
        hostIds,
        handled: handled.current,
        open: (target) => router.push({
          pathname: '/chat/[id]',
          params: {
            id: target.sessionId,
            host: target.hostId,
            ...(target.requestId ? { requestId: target.requestId } : {}),
            ...(target.action ? { notificationAction: target.action } : {}),
          },
        }),
      })
      if (routed) Notifications.clearLastNotificationResponse()
    }
    const subscription =
      Notifications.addNotificationResponseReceivedListener(respond)
    respond(Notifications.getLastNotificationResponse())
    return () => {
      active = false
      subscription.remove()
    }
  }, [registry.hosts, ready, navigation?.key, credential, relocate])
  // A computer's new public address: applied as it arrives while the app is open,
  // and for any still in the notification center at launch or on coming back.
  useEffect(() => {
    if (Platform.OS === 'web' || !ready) return
    const sweep = () => {
      hostUrlQueue.current = hostUrlQueue.current.then(async () => {
        const presented = await Notifications.getPresentedNotificationsAsync().catch(() => [])
        // Newest first so the latest address wins and older ones are dismissed without regressing the URL.
        for (const notification of [...presented].sort((a, b) => notificationDate(b) - notificationDate(a)))
          await applyHostUrlNotification(
            notification,
            { hosts: hostsRef.current, credential, relocate },
            appliedHostUrlDate.current,
          )
      })
    }
    const received = Notifications.addNotificationReceivedListener((notification) => {
      hostUrlQueue.current = hostUrlQueue.current.then(() =>
        applyHostUrlNotification(
          notification,
          { hosts: hostsRef.current, credential, relocate },
          appliedHostUrlDate.current,
        )
      )
    })
    const transition = foregroundTransitions(AppState.currentState)
    const listener = AppState.addEventListener('change', (state) => {
      if (transition(state) === 'returned') sweep()
    })
    sweep()
    return () => {
      received.remove()
      listener.remove()
    }
  }, [ready, credential, relocate])
  useEffect(() => {
    if (
      Platform.OS === 'web' ||
      !snapshot ||
      !fresh ||
      !preferencesReady ||
      preferencesError
    )
      return
    const host = registry.hosts.find((item) => item.id === snapshot.hostId)
    if (!host) return
    const currentFallback = fallback.current
    void currentFallback
      .observe(snapshot, push?.status, preferences, {
        permitted: async () => (await Notifications.getPermissionsAsync()).granted,
        schedule: (event) =>
          Notifications.scheduleNotificationAsync({
            identifier: `${snapshot.hostId}:${event.key}`,
            content: {
              title:
                snapshot.sessions.find(
                  (session) => session.id === event.sessionId
                )?.title || host.name,
              subtitle: host.name,
              body: event.preview,
              categoryIdentifier: event.category,
              sound: 'default',
              data: {
                hostId: snapshot.hostId,
                sessionId: event.sessionId,
                requestId: event.requestId ?? '',
                eventType: event.kind,
              },
            },
            trigger: channelTriggerFor(Platform.OS, event.kind),
          }),
      })
      .catch(() => {})
    return () => currentFallback.cancel()
  }, [
    snapshot,
    fresh,
    registry.hosts,
    preferences,
    preferencesReady,
    preferencesError,
    push?.status,
  ])
  return null
}
