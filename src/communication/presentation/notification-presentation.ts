import { ArrowRightLeft, Asterisk, BatteryWarning, CalendarClock, Pill, TriangleAlert, UserRoundCheck, Wifi, WifiOff, Wrench, type LucideIcon } from 'lucide-react';
import { isReminder, isUrgent, type CaregiverNotification, type NotificationKind } from '../domain/model/notification.entity.ts';

export const NOTIFICATION_KIND: Record<NotificationKind, { icon: LucideIcon; tone: string }> = {
  assistance_request: { icon: Asterisk, tone: 'bg-alivia-danger/10 text-alivia-danger' },
  low_battery: { icon: BatteryWarning, tone: 'bg-alivia-warning-soft text-alivia-warning' },
  upcoming_activity: { icon: CalendarClock, tone: 'bg-alivia-primary-mist text-alivia-primary' },
  incident_update: { icon: Wrench, tone: 'bg-alivia-mint text-alivia-secondary-deep' },
  handover_escalated: { icon: ArrowRightLeft, tone: 'bg-alivia-danger/10 text-alivia-danger' },
  medication_overdue: { icon: Pill, tone: 'bg-alivia-warning-soft text-alivia-warning' },
  shift_reminder: { icon: UserRoundCheck, tone: 'bg-alivia-primary-mist text-alivia-primary' },
  medication_reminder: { icon: Pill, tone: 'bg-alivia-primary-mist text-alivia-primary' },
  actuator_failure: { icon: TriangleAlert, tone: 'bg-alivia-danger/10 text-alivia-danger' },
  edge_disconnected: { icon: WifiOff, tone: 'bg-alivia-warning-soft text-alivia-warning' },
  edge_reconnected: { icon: Wifi, tone: 'bg-alivia-mint text-alivia-secondary-deep' },
};


/** Worded, not only colored, so a reminder never reads as an alert and a critical alert never reads as routine. */
export function priorityLabel(item: CaregiverNotification): string {
  if (isReminder(item)) return 'Recordatorio';
  return isUrgent(item) ? 'Alerta crítica' : 'Alerta';
}
