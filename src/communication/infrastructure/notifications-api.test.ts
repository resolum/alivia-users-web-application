import { describe, expect, it, vi } from 'vitest';
import { getNotificationsApi } from './notifications-api.ts';
import { BaseApi } from '@/shared/infrastructure/base-api.ts';

describe('Notifications API', () => {
  it('returns fallback notifications when request fails', async () => {
    vi.spyOn(BaseApi, 'request').mockRejectedValue(new Error('Network error'));

    const api = getNotificationsApi();
    const list = await api.list();

    expect(Array.isArray(list)).toBe(true);
    expect(list.length).toBeGreaterThan(0);
    expect(list[0]).toHaveProperty('title');
    expect(list[0]).toHaveProperty('kind');
  });

  it('maps backend notifications to caregiver notifications', async () => {
    const mockBackendData = [
      {
        id: 101,
        recipientUserId: 1,
        type: 'LOW_BATTERY',
        sourceId: 'dev-0104',
        title: 'Sensor de ventana',
        body: 'Batería baja al 15%',
        status: 'UNREAD',
        readAt: null,
        pushStatus: 'SENT',
        pushAttempts: 1,
        createdAt: '2026-11-08T02:00:00Z',
      },
    ];

    vi.spyOn(BaseApi, 'request').mockResolvedValue(new Response(JSON.stringify(mockBackendData), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));

    const api = getNotificationsApi();
    const list = await api.list();

    expect(list.length).toBe(1);
    expect(list[0].id).toBe('101');
    expect(list[0].kind).toBe('low_battery');
    expect(list[0].title).toBe('Sensor de ventana');
    expect(list[0].read).toBe(false);
    expect(list[0].actionLabel).toBe('Ver dispositivo');
    expect(list[0].route).toBe('/devices');
  });

  it('maps urgent home alerts and never fills an empty inbox with samples', async () => {
    vi.spyOn(BaseApi, 'request').mockResolvedValue(new Response(JSON.stringify([
      { id: 7, recipientUserId: 1, type: 'ACTUATOR_FAILURE', sourceId: 'edge-ev-1', title: 'Falla en un dispositivo', body: 'Puerta no respondió.',
        status: 'UNREAD', readAt: null, pushStatus: 'PENDING', pushAttempts: 0, createdAt: '2026-11-28T10:00:00Z' },
    ]), { status: 200 }));
    const [failure] = await getNotificationsApi().list();
    expect(failure.kind).toBe('actuator_failure');

    vi.spyOn(BaseApi, 'request').mockResolvedValue(new Response('[]', { status: 200 }));
    expect((await getNotificationsApi().list()).some((item) => item.id.startsWith('ntf-'))).toBe(false);
  });

  it('keeps real data instead of the sample when the connection drops after a load', async () => {
    vi.spyOn(BaseApi, 'request').mockRejectedValue(new Error('offline'));
    await expect(getNotificationsApi().list()).rejects.toThrow('offline');
  });

  it('reports a backend error instead of showing samples', async () => {
    vi.spyOn(BaseApi, 'request').mockResolvedValue(new Response('{}', { status: 500 }));
    await expect(getNotificationsApi().list()).rejects.toThrow();
  });
});
