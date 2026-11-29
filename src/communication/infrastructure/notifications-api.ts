import { BaseApi } from '@/shared/infrastructure/base-api.ts';
import { LocalCollection, respond } from '@/shared/infrastructure/local-collection.ts';
import type { CaregiverNotification, NotificationKind } from '../domain/model/notification.entity.ts';

export interface NotificationsApi {
  list(): Promise<CaregiverNotification[]>;
  markRead(ids: readonly string[]): Promise<void>;
  /** Confirms one critical alert; rejects when the backend did not record it. */
  confirm(id: string): Promise<void>;
  publish(notification: CaregiverNotification): Promise<void>;
}

interface BackendNotification {
  id: number;
  recipientUserId: number;
  type: string;
  sourceId: string;
  title: string;
  body: string;
  status: string;
  readAt: string | null;
  pushStatus: string;
  pushAttempts: number;
  createdAt: string;
}

const BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/$/, '');

/** Alerts raised by the app itself (escalations, reminders): only families' browsers keep them. */
const notifications = new LocalCollection<CaregiverNotification>('alivia.communication.notifications', () => []);

function mapBackendTypeToKind(type: string, sourceId: string): NotificationKind {
  switch (type) {
    case 'CARE_ACTIVITY_REMINDER':
      // The reminder id set by the app says what it reminds of.
      if (sourceId.startsWith('reminder-shift-')) return 'shift_reminder';
      return sourceId.startsWith('reminder-dose-') ? 'medication_reminder' : 'upcoming_activity';
    case 'LOW_BATTERY':
      return 'low_battery';
    case 'HELP_REQUESTED':
    case 'HELP_REQUEST_DELAYED':
      return 'assistance_request';
    case 'ACTUATOR_FAILURE':
      return 'actuator_failure';
    case 'EDGE_DISCONNECTED':
      return 'edge_disconnected';
    case 'EDGE_RECONNECTED':
      return 'edge_reconnected';
    default:
      return 'incident_update';
  }
}

const ROUTES: Partial<Record<NotificationKind, string>> = {
  shift_reminder: '/shifts',
  medication_reminder: '/medications',
  // The source of a home alert is the Edge event ("edge-..."), not a device id, so it opens the whole home.
  assistance_request: '/devices',
  low_battery: '/devices',
  actuator_failure: '/devices',
  edge_disconnected: '/devices',
  edge_reconnected: '/devices',
};

const ACTION_LABELS: Partial<Record<NotificationKind, string>> = {
  assistance_request: 'Ver solicitud',
  low_battery: 'Ver dispositivo',
  actuator_failure: 'Ver dispositivo',
  edge_disconnected: 'Ver estado del hogar',
  edge_reconnected: 'Ver estado del hogar',
};

// Sample notices older versions stored in the browser; never shown again.
const OLD_SAMPLE_IDS = new Set(['ntf-1', 'ntf-2', 'ntf-3', 'ntf-4']);
const localAlerts = () => notifications.all().filter((item) => !OLD_SAMPLE_IDS.has(item.id));

function toCaregiverNotification(b: BackendNotification): CaregiverNotification {
  const kind = mapBackendTypeToKind(b.type, b.sourceId ?? '');
  const route = ROUTES[kind] ?? '/activities';
  const actionLabel = ACTION_LABELS[kind] ?? 'Ver detalle';

  return {
    id: String(b.id),
    kind,
    title: b.title,
    body: b.body,
    createdAt: b.createdAt ?? new Date().toISOString(),
    read: b.status === 'READ',
    route,
    actionLabel,
  };
}

const localNotificationsApi: NotificationsApi = {
  list: () => respond(localAlerts()),
  markRead: async (ids) => {
    notifications.replaceAll(notifications.all().map((item) => (ids.includes(item.id) ? { ...item, read: true } : item)));
    return respond(undefined);
  },
  confirm: (id) => localNotificationsApi.markRead([id]),
  publish: async (notification) => {
    notifications.save(notification);
    return respond(undefined);
  },
};

let everLoaded = false;

const httpNotificationsApi: NotificationsApi = {
  list: async () => {
    let res: Response;
    try {
      res = await BaseApi.request(`${BASE_URL}/notifications`, {
        method: 'GET',
        headers: { 'Accept': 'application/json' },
      }, { authenticated: true });
    } catch (error) {
      // Once real data arrived, a lost connection keeps it on screen instead of swapping in the sample.
      if (everLoaded) throw error;
      return localNotificationsApi.list();
    }
    if (!res.ok) throw new Error(`No se pudieron leer las notificaciones (${res.status}).`);
    everLoaded = true;
    const data: unknown = await res.json();
    // Alerts raised in this browser (escalations, reminders) live locally.
    const local = localAlerts();
    return [...(Array.isArray(data) ? (data as BackendNotification[]).map(toCaregiverNotification) : []), ...local];
  },
  markRead: async (ids) => {
    try {
      const numericIds = ids.map((id) => Number(id)).filter((id) => !Number.isNaN(id));
      if (numericIds.length > 0) {
        await BaseApi.request(`${BASE_URL}/notifications/read`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids: numericIds }),
        }, { authenticated: true });
      }
    } catch {
      // fallback
    }
    await localNotificationsApi.markRead(ids);
  },
  confirm: async (id) => {
    if (Number.isNaN(Number(id))) return localNotificationsApi.confirm(id);
    const res = await BaseApi.request(`${BASE_URL}/notifications/${encodeURIComponent(id)}/read`, { method: 'POST' }, { authenticated: true });
    if (!res.ok) throw new Error(`No se pudo confirmar la alerta (${res.status}).`);
  },
  // POST /notifications is administrator-only (403 for families), so alerts raised in the app stay in this browser;
  // list() already merges them with the backend ones.
  publish: (notification) => localNotificationsApi.publish(notification),
};

export function getNotificationsApi(): NotificationsApi {
  return httpNotificationsApi;
}
