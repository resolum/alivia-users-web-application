import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { X } from 'lucide-react';
import { formatDateTime, formatRelative } from '@/shared/domain/model/valueobjects/relative-time.ts';
import { Button, Drawer, StatusDot, Toast, useToast } from '@/shared/presentation/components/ui/index.ts';
import {
  confirmAlert,
  isNotificationsSample,
  markNotificationsRead,
  subscribeToAlertDetail,
  watchNotifications,
} from '../../application/notifications.store.ts';
import { isReminder, isUrgent, type CaregiverNotification } from '../../domain/model/notification.entity.ts';
import { NOTIFICATION_KIND, priorityLabel } from '../notification-presentation.ts';
import { useNotifications } from '../useNotifications.ts';

const TRAY_LIMIT = 3;

interface AlertCenterProps {
  /** Name of the assisted person the alerts are about; null while unknown. */
  readonly personName: string | null;
}

function Row({ label, children }: { readonly label: string; readonly children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-alivia-primary-mist py-3 text-sm last:border-0">
      <dt className="text-alivia-text-muted">{label}</dt>
      <dd className="font-semibold text-alivia-primary-dark">{children}</dd>
    </div>
  );
}

interface AlertDetailProps {
  readonly item: CaregiverNotification | null;
  readonly personName: string;
  readonly onConfirm: (id: string) => void;
  readonly onClose: () => void;
}

function AlertDetail({ item, personName, onConfirm, onClose }: AlertDetailProps) {
  const navigate = useNavigate();
  const critical = item !== null && isUrgent(item);

  // Reading a routine alert is enough; a critical one waits for an explicit confirmation.
  useEffect(() => {
    if (item && !item.read && !isUrgent(item)) markNotificationsRead([item.id]).catch(() => undefined);
  }, [item]);

  return (
    <Drawer
      open={item !== null}
      onClose={onClose}
      title={item?.title ?? ''}
      description={item ? priorityLabel(item) : undefined}
      footer={
        item && (
          <div className="flex w-full flex-col gap-2">
            {critical && !item.read && (
              <Button onClick={() => onConfirm(item.id)} className="w-full">
                Confirmar que la atiendo
              </Button>
            )}
            <div className="flex gap-2">
              <Button
                variant={critical && !item.read ? 'soft' : 'primary'}
                className="flex-1"
                onClick={() => {
                  onClose();
                  void navigate(item.route);
                }}
              >
                {item.actionLabel}
              </Button>
              <Button variant="ghost" onClick={onClose}>
                Cerrar
              </Button>
            </div>
          </div>
        )
      }
    >
      {item && (
        <div className="flex flex-col gap-5">
          <p className="text-base text-alivia-text">{item.body}</p>
          <dl className="rounded-2xl bg-alivia-page px-4">
            <Row label="Persona">{personName}</Row>
            <Row label="Necesidad">{item.title}</Row>
            <Row label="Prioridad">
              <StatusDot tone={critical ? 'danger' : 'warning'}>{critical ? 'Crítica' : 'Normal'}</StatusDot>
            </Row>
            <Row label="Momento">
              <time dateTime={item.createdAt}>
                {formatDateTime(item.createdAt)} ({formatRelative(item.createdAt).toLowerCase()})
              </time>
            </Row>
            <Row label="Estado">{item.read ? (critical ? 'Confirmada' : 'Leída') : critical ? 'Pendiente de confirmar' : 'Sin leer'}</Row>
          </dl>
        </div>
      )}
    </Drawer>
  );
}

function TrayCard({
  item,
  personName,
  onConfirm,
  onDetail,
  onDismiss,
}: {
  readonly item: CaregiverNotification;
  readonly personName: string;
  readonly onConfirm: () => void;
  readonly onDetail: () => void;
  readonly onDismiss: () => void;
}) {
  const critical = isUrgent(item);
  const kind = NOTIFICATION_KIND[item.kind];
  return (
    <li
      role={critical ? 'alert' : undefined}
      className={[
        // One card on a phone so the tray never hides the screen; the rest are behind "Ver más".
        'pointer-events-auto rounded-2xl border bg-white p-4 shadow-lg max-sm:[&:nth-child(n+2)]:hidden',
        critical ? 'border-alivia-danger/50' : 'border-alivia-primary-mist',
        // Slides up from where it docks; transitions (not keyframes) so a burst of alerts retargets instead of restarting.
        'transition-[opacity,translate] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] starting:translate-y-2 starting:opacity-0',
        'motion-reduce:starting:translate-y-0',
      ].join(' ')}
    >
      <div className="flex items-start gap-3">
        <span aria-hidden="true" className={`grid size-10 shrink-0 place-items-center rounded-full ${kind.tone}`}>
          <kind.icon className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-baseline justify-between gap-x-3 text-xs font-bold">
            <span className={critical ? 'text-alivia-danger' : 'text-alivia-warning'}>{priorityLabel(item)}</span>
            <time dateTime={item.createdAt} className="font-semibold text-alivia-text-muted tabular-nums">
              {formatRelative(item.createdAt)}
            </time>
          </p>
          <p className="mt-0.5 font-bold break-words text-alivia-primary-dark">{item.title}</p>
          <p className="text-sm text-alivia-text-muted">{personName}</p>
          <p className="mt-1 line-clamp-2 text-sm break-words text-alivia-text">{item.body}</p>
        </div>
        {!critical && (
          <button
            type="button"
            aria-label={`Ocultar aviso: ${item.title}`}
            onClick={onDismiss}
            className="-mt-1 -mr-1 grid size-11 shrink-0 place-items-center rounded-full text-alivia-text-muted hover:bg-alivia-page"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        )}
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        {critical && (
          <Button onClick={onConfirm} className="flex-1">
            Confirmar
          </Button>
        )}
        <Button variant={critical ? 'outline' : 'soft'} onClick={onDetail} className="flex-1">
          Ver detalle
        </Button>
      </div>
    </li>
  );
}

/**
 * Pop-up tray for written alerts plus their detail sheet. Critical alerts stay until confirmed;
 * routine ones that arrive while the app is open can be hidden and remain in the bell.
 */
export function AlertCenter({ personName }: AlertCenterProps) {
  const { items } = useNotifications();
  const [openedAt] = useState(() => Date.now());
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());
  const [detailId, setDetailId] = useState<string | null>(null);
  const person = personName ?? 'Persona asistida';
  const [notice, notify] = useToast();
  const confirm = (id: string) =>
    confirmAlert(id).catch(() => notify('No pudimos confirmar la alerta. Revisa tu conexión e inténtalo de nuevo.'));

  useEffect(() => watchNotifications(), []);
  useEffect(() => subscribeToAlertDetail(setDetailId), []);

  // Sample alerts never pop up: they would look like a real emergency.
  const tray = isNotificationsSample()
    ? []
    : items.filter(
      (item) => !item.read && !isReminder(item) && !dismissed.has(item.id) && (isUrgent(item) || Date.parse(item.createdAt) > openedAt),
    );
  const detail = items.find((item) => item.id === detailId) ?? null;

  return (
    <>
      <section
        aria-label="Alertas"
        aria-live="polite"
        className="pointer-events-none fixed inset-x-2 bottom-[max(0.5rem,env(safe-area-inset-bottom))] z-30 sm:inset-x-auto sm:right-4 sm:bottom-4 sm:w-96"
      >
        {tray.length > 0 && (
          <ul className="flex flex-col gap-2">
            {tray.slice(0, TRAY_LIMIT).map((item) => (
              <TrayCard
                key={item.id}
                item={item}
                personName={person}
                onConfirm={() => confirm(item.id)}
                onDetail={() => setDetailId(item.id)}
                onDismiss={() => setDismissed((current) => new Set(current).add(item.id))}
              />
            ))}
            {[
              { hidden: tray.length - 1, className: 'sm:hidden' },
              { hidden: tray.length - TRAY_LIMIT, className: 'max-sm:hidden' },
            ].map(
              ({ hidden, className }) =>
                hidden > 0 && (
                  <li key={className} className={`pointer-events-auto self-end ${className}`}>
                    <Link
                      to="/notifications"
                      className="inline-flex min-h-11 items-center rounded-lg bg-white px-4 text-sm font-semibold text-alivia-primary-dark shadow-md hover:bg-alivia-primary-mist"
                    >
                      Ver {hidden} {hidden === 1 ? 'alerta más' : 'alertas más'}
                    </Link>
                  </li>
                ),
            )}
          </ul>
        )}
      </section>
      <AlertDetail item={detail} personName={person} onConfirm={confirm} onClose={() => setDetailId(null)} />
      <Toast message={notice} />
    </>
  );
}
