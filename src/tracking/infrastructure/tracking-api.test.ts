import { describe, expect, it } from 'vitest';
import { roomNameOf, toDeviceEvent, toHomeDevices, type HomeStatusResource } from './tracking-api.ts';

describe('toHomeDevices', () => {
  const resource: HomeStatusResource = {
    householdId: 13,
    edgeLink: 'ONLINE',
    lastUpdatedAt: '2026-11-27T15:00:00Z',
    edges: [
      { edgeId: 1, kind: 'MICROPHONE', link: 'UNKNOWN' },
      { edgeId: 2, kind: 'ACTUATOR', link: 'ONLINE', lastReportAt: '2026-11-27T15:00:00Z' },
    ],
    devices: [
      { deviceId: 1, alias: 'Micrófono dormitorio', type: 'MICROPHONE', roomKey: 'habitacion-1', connectionStatus: 'UNKNOWN', stale: false },
      { deviceId: 4, alias: 'Puerta principal', type: 'DOOR', roomKey: 'habitacion-1', connectionStatus: 'CONNECTED', operationalStatus: 'OK',
        currentState: 'OPEN', lastCommunicationAt: '2026-11-27T15:00:00Z', stale: false },
      { deviceId: 5, alias: 'Cortina', type: 'CURTAIN', roomKey: 'main-bedroom', connectionStatus: 'CONNECTED', operationalStatus: 'FAILED',
        batteryPct: 15, faults: ['Servo bloqueado'], lastUpdatedAt: '2026-11-27T14:00:00Z', stale: true },
    ],
  };

  it('groups the devices by room and maps their kind, state and power', () => {
    const home = toHomeDevices(resource);
    expect(home.rooms.map((room) => room.name)).toEqual(['Habitación 1', 'Main bedroom']);
    expect(home.hubOnline).toBe(true);
    const [mic, door, curtain] = home.devices;
    expect(mic).toMatchObject({ code: 'DEV-0001', kind: 'microphone', online: false, stateLabel: 'Aún no reporta', hasReported: false });
    expect(door.hasReported).toBe(true);
    expect(door).toMatchObject({ kind: 'door_sensor', online: true, stateLabel: 'Abierta', roomName: 'Habitación 1' });
    expect(door.power).toEqual({ type: 'wired' });
    expect(curtain).toMatchObject({ kind: 'curtain', online: false, stateLabel: 'Con falla' });
    expect(curtain.batteryLevel).toBe(15);
    expect(curtain.history[0]).toMatchObject({ title: 'Falla reportada', detail: 'Servo bloqueado' });
  });

  it('maps the edges of the home', () => {
    const [voice, actuators] = toHomeDevices(resource).edges ?? [];
    expect(voice).toMatchObject({ id: '1', kind: 'voice', name: 'Edge de control por voz', link: 'unknown', lastReportAt: null });
    expect(actuators).toMatchObject({ kind: 'actuators', link: 'online', lastReportAt: '2026-11-27T15:00:00Z' });
  });

  it('names rooms from their keys', () => {
    expect(roomNameOf('habitacion-3')).toBe('Habitación 3');
    expect(roomNameOf('sala_principal')).toBe('Sala principal');
    expect(roomNameOf('')).toBe('Sin habitación');
  });
});

describe('device events', () => {
  it('fills each device history from the recent events and tells its last action', async () => {
    const { lastAction } = await import('../domain/model/device.entity.ts');
    const home = toHomeDevices({
      householdId: 1, edgeLink: 'OFFLINE', offlineSince: '2026-11-28T10:00:00Z', mayHavePendingEvents: true,
      devices: [{ deviceId: 7, alias: 'Luz', type: 'LIGHT', roomKey: 'sala', connectionStatus: 'CONNECTED', stale: true }],
    }, [
      { eventId: 'e1', type: 'COMMAND_REQUESTED', deviceId: 7, action: 'on', occurredAt: '2026-11-28T09:00:00Z' },
      { eventId: 'e2', type: 'COMMAND_RESULT', deviceId: 7, action: 'on', result: 'FAILED', origin: 'SYNCED', occurredAt: '2026-11-28T09:00:01Z' },
      { eventId: 'e3', type: 'HELP_REQUESTED', occurredAt: '2026-11-28T09:30:00Z' },
    ]);
    const [light] = home.devices;
    expect(home).toMatchObject({ hubOnline: false, offlineSince: '2026-11-28T10:00:00Z', mayHavePendingEvents: true });
    expect(light.history.map((event) => event.id)).toEqual(['e2', 'e1']);
    expect(lastAction(light.history)).toMatchObject({ title: 'No se pudo encender', tone: 'warning', synced: true });
  });

  it('describes a voice command rejected for low confidence without running anything', () => {
    expect(toDeviceEvent({ eventId: 'x', type: 'COMMAND_REJECTED', result: 'REJECTED_LOW_CONFIDENCE', occurredAt: '2026-11-28T09:00:00Z' }))
      .toMatchObject({ title: 'Orden no reconocida', command: true, tone: 'info' });
  });
});
