export type NotificationKind =
  | 'assistance_request'
  | 'low_battery'
  | 'upcoming_activity'
  | 'incident_update'
  | 'handover_escalated'
  | 'medication_overdue'
  | 'shift_reminder'
  | 'medication_reminder'
  | 'actuator_failure'
  | 'edge_disconnected'
  | 'edge_reconnected';

/** Notice delivered to a caregiver. Backend equivalent: Notification (Comunicaciones, pending contract). */
export interface CaregiverNotification {
  readonly id: string;
  readonly kind: NotificationKind;
  readonly title: string;
  readonly body: string;
  readonly createdAt: string;
  readonly read: boolean;
  /** In-app destination of the call to action. */
  readonly route: string;
  readonly actionLabel: string;
}

const REMINDERS: readonly NotificationKind[] = ['upcoming_activity', 'shift_reminder', 'medication_reminder'];

/** Reminders announce what is coming; every other kind is an alert about a failure, risk or lapse. */
export const isReminder = (notification: CaregiverNotification) => REMINDERS.includes(notification.kind);

const CRITICAL: readonly NotificationKind[] = ['assistance_request', 'actuator_failure', 'handover_escalated'];

/** Critical alerts stand apart and ask the caregiver to confirm them; the backend sends the same ones as urgent push. */
export const isUrgent = (notification: CaregiverNotification) => CRITICAL.includes(notification.kind);

export function isToday(notification: CaregiverNotification, now: Date = new Date()): boolean {
  return new Date(notification.createdAt).toDateString() === now.toDateString();
}
