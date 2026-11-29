import { BaseApi } from '@/shared/infrastructure/base-api.ts';
import { LocalCollection, respond } from '@/shared/infrastructure/local-collection.ts';
import type { CaregiverNotification, NotificationKind } from '../domain/model/notification.entity.ts';

export interface NotificationsApi {
  readonly isSample: boolean;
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

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const notifications = new LocalCollection<CaregiverNotification>('alivia.communication.notifications', () => [
  {
    id: 'ntf-1', kind: 'assistance_request', title: 'Solicitud de asistencia',
    body: 'Don Alberto pidió ayuda desde el micrófono asistencial SOS.', createdAt: ago(2), read: false,
    route: '/devices?device=dev-0101', actionLabel: 'Ver solicitud',
  },
  {
    id: 'ntf-2', kind: 'low_battery', title: 'Batería baja',
    body: 'El sensor de ventana tiene 18 % de carga.', createdAt: ago(12), read: false,
    route: '/devices?device=dev-0104', actionLabel: 'Ver dispositivo',
  },
  {
    id: 'ntf-3', kind: 'upcoming_activity', title: 'Actividad próxima',
    body: 'Almuerzo nutritivo y balanceado programado para la 1:00 p. m.', createdAt: ago(30), read: false,
    route: '/activities', actionLabel: 'Ver actividad',
  },
  {
    id: 'ntf-4', kind: 'incident_update', title: 'Visita técnica programada',
    body: 'Santiago Vega revisará el sensor de ventana (INC-2026-0084).', createdAt: ago(60 * 26), read: true,
    route: '/incidents/inc-0084', actionLabel: 'Ver seguimiento',
  },
]);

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

function mapKindToBackendType(kind: NotificationKind): string {
  switch (kind) {
    case 'low_battery':
      return 'LOW_BATTERY';
    case 'assistance_request':
      return 'HELP_REQUEST_DELAYED';
    case 'upcoming_activity':
    case 'shift_reminder':
    case 'medication_reminder':
      return 'CARE_ACTIVITY_REMINDER';
    default:
      return 'ASSIGNMENT_CREATED';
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

const SEED_IDS = new Set(['ntf-1', 'ntf-2', 'ntf-3', 'ntf-4']);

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
  isSample: true,
  list: () => respond(notifications.all()),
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
let usingSample = false;

const httpNotificationsApi: NotificationsApi = {
  get isSample() {
    return usingSample;
  },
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
      usingSample = true;
      return localNotificationsApi.list();
    }
    if (!res.ok) throw new Error(`No se pudieron leer las notificaciones (${res.status}).`);
    everLoaded = true;
    usingSample = false;
    const data: unknown = await res.json();
    // Alerts raised in this browser (escalations, reminders) live locally; the sample seed never mixes with real data.
    const local = notifications.all().filter((item) => !SEED_IDS.has(item.id));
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
    if (usingSample || Number.isNaN(Number(id))) return localNotificationsApi.confirm(id);
    const res = await BaseApi.request(`${BASE_URL}/notifications/${encodeURIComponent(id)}/read`, { method: 'POST' }, { authenticated: true });
    if (!res.ok) throw new Error(`No se pudo confirmar la alerta (${res.status}).`);
  },
  publish: async (notification) => {
    try {
      await BaseApi.request(`${BASE_URL}/notifications`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          recipientUserId: 1,
          type: mapKindToBackendType(notification.kind),
          sourceId: notification.id,
          title: notification.title,
          body: notification.body,
        }),
      }, { authenticated: true });
    } catch {
      // fallback
    }
    await localNotificationsApi.publish(notification);
  },
};

export function getNotificationsApi(): NotificationsApi {
  return httpNotificationsApi;
}
