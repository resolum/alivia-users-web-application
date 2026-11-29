import { useEffect } from 'react';
import { runCareChecks } from '@/assistance/index.ts';
import { AlertCenter } from '@/communication/index.ts';
import { BaseApi } from '@/shared/infrastructure/base-api.ts';
import { AppLayout } from '@/shared/presentation/components/layout/AppLayout.tsx';
import { useLoad } from '@/shared/presentation/hooks/useLoad.ts';
import { useSession } from '@/shared/presentation/hooks/useSession.ts';
import { AppTopBar } from './AppTopBar.tsx';

const CHECK_EVERY_MS = 60_000;

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/$/, '');
const PEOPLE_PATH = (import.meta.env.VITE_ASSISTED_PERSONS_ENDPOINT_PATH ?? 'assisted-persons').replace(/^\//, '');

/** Only the real name: the assistance store falls back to sample people, which an alert must never name. */
async function assistedPersonName(): Promise<string | null> {
  if (!API_BASE_URL) return null;
  try {
    const response = await BaseApi.request(`${API_BASE_URL}/${PEOPLE_PATH}`, { method: 'GET' }, { authenticated: true });
    if (!response.ok) return null;
    const data: unknown = await response.json();
    const person = (Array.isArray(data) ? data[0] : data) as { firstName?: string; lastName?: string } | undefined;
    return [person?.firstName, person?.lastName].filter(Boolean).join(' ') || null;
  } catch {
    return null;
  }
}

/** App composition of the shared shell and top bar. */
export function AppShell() {
  const { accessLevel, user } = useSession();
  const displayName = user?.displayName;
  // Alerts name the person they are about; without it they still show, with a neutral label.
  const person = useLoad(assistedPersonName, [user?.id]);

  // Escalations, overdue-dose alerts and reminders fire on time, whatever screen is open.
  useEffect(() => {
    const check = () => void runCareChecks({ accessLevel, displayName }).catch(() => undefined);
    check();
    const timer = setInterval(check, CHECK_EVERY_MS);
    // Reminders held back while offline go out as soon as the connection returns, if still pertinent.
    window.addEventListener('online', check);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', check);
    };
  }, [accessLevel, displayName]);

  return (
    <>
      <AppLayout
        topBar={<AppTopBar />}
      />
      <AlertCenter personName={person.state.status === 'ready' ? person.state.data : null} />
    </>
  );
}
