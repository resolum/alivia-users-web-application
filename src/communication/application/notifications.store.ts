import type { CaregiverNotification } from '../domain/model/notification.entity.ts';
import { getNotificationsApi } from '../infrastructure/notifications-api.ts';

type Listener = (notifications: readonly CaregiverNotification[]) => void;
const listeners = new Set<Listener>();
let current: readonly CaregiverNotification[] = [];

function publish(next: readonly CaregiverNotification[]) {
  current = next;
  listeners.forEach((listener) => listener(current));
}

/** Lets the top bar badge and the panel share one list. Returns the unsubscribe. */
export function subscribeToNotifications(listener: Listener): () => void {
  listeners.add(listener);
  listener(current);
  return () => listeners.delete(listener);
}

export const isNotificationsSample = () => getNotificationsApi().isSample;

let inflight: Promise<readonly CaregiverNotification[]> | null = null;

/** Bell, tray and page share one request while it is running. */
export function loadNotifications(): Promise<readonly CaregiverNotification[]> {
  inflight ??= getNotificationsApi().list()
    .then((list) => {
      const sorted = [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      publish(sorted);
      return sorted;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

const REFRESH_EVERY_MS = 30_000;

/**
 * Keeps the list fresh while the shell is open: alerts that could not reach an offline caregiver
 * stay pending on the backend and arrive here as soon as the connection or the tab comes back.
 */
export function watchNotifications(): () => void {
  const refresh = () => void loadNotifications().catch(() => undefined);
  const onVisible = () => {
    if (document.visibilityState === 'visible') refresh();
  };
  const timer = setInterval(refresh, REFRESH_EVERY_MS);
  window.addEventListener('online', refresh);
  document.addEventListener('visibilitychange', onVisible);
  return () => {
    clearInterval(timer);
    window.removeEventListener('online', refresh);
    document.removeEventListener('visibilitychange', onVisible);
  };
}

type DetailListener = (id: string | null) => void;
const detailListeners = new Set<DetailListener>();

/** Opens the written detail of an alert from anywhere (bell, page or tray). */
export function openAlertDetail(id: string | null): void {
  detailListeners.forEach((listener) => listener(id));
}

export function subscribeToAlertDetail(listener: DetailListener): () => void {
  detailListeners.add(listener);
  return () => detailListeners.delete(listener);
}

/** Lets other contexts raise an alert (escalated handover, missed medication). */
export async function publishNotification(notification: Omit<CaregiverNotification, 'createdAt' | 'read'>): Promise<void> {
  const created: CaregiverNotification = { ...notification, createdAt: new Date().toISOString(), read: false };
  await getNotificationsApi().publish(created);
  publish([created, ...current.filter((item) => item.id !== created.id)]);
}

/** Confirms a critical alert; on failure the alert comes back as pending and the error reaches the caller. */
export async function confirmAlert(id: string): Promise<void> {
  publish(current.map((item) => (item.id === id ? { ...item, read: true } : item)));
  try {
    await getNotificationsApi().confirm(id);
  } catch (error) {
    publish(current.map((item) => (item.id === id ? { ...item, read: false } : item)));
    throw error;
  }
}

export async function markNotificationsRead(ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  // Optimistic: the badge clears at once and the request confirms in the background.
  publish(current.map((item) => (ids.includes(item.id) ? { ...item, read: true } : item)));
  await getNotificationsApi().markRead(ids);
}
