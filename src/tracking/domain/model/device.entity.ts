import type { BaseEntity } from '@/shared/domain/model/base-entity.ts';

export type DeviceKind = 'microphone' | 'light' | 'window_sensor' | 'door_sensor' | 'curtain';

export type DevicePower =
  | { readonly type: 'wired' }
  | { readonly type: 'battery'; readonly level: number; readonly cell: string };

/** operational: working; attention: working but needs action soon; offline: not reporting. */
export type DeviceHealth = 'operational' | 'attention' | 'offline';

export interface DeviceEvent {
  /** Id the Edge gave the event; absent on sample data. */
  readonly id?: string;
  readonly at: string;
  readonly title: string;
  readonly detail: string;
  readonly tone: 'ok' | 'info' | 'warning';
  /** A command asked by voice or panel (request, result or rejection), not a state report. */
  readonly command?: boolean;
  /** Executed in the home without Internet and synced later. */
  readonly synced?: boolean;
}

/** The latest command of a history (newest first), i.e. the device's last action. */
export const lastAction = (history: readonly DeviceEvent[]): DeviceEvent | null =>
  history.find((event) => event.command) ?? null;

export interface DeviceProps {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly description: string;
  readonly kind: DeviceKind;
  readonly roomId: string;
  readonly roomName: string;
  /** Position inside the room ("Ventana Este"), when the installer recorded one. */
  readonly placement: string | null;
  readonly power: DevicePower;
  readonly online: boolean;
  /** Human state reported by the device ("Ventana cerrada"). */
  readonly stateLabel: string;
  readonly connectivity: string;
  readonly lastSyncAt: string;
  readonly technicianName: string;
  readonly history: readonly DeviceEvent[];
}

export const LOW_BATTERY = 20;

/** lastSyncAt of a device that has never reported anything. */
export const NEVER_SYNCED = new Date(0).toISOString();

/** A device installed in the home. Backend equivalent: Device (Telemetría). */
export class Device implements BaseEntity {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly description: string;
  readonly kind: DeviceKind;
  readonly roomId: string;
  readonly roomName: string;
  readonly placement: string | null;
  readonly power: DevicePower;
  readonly online: boolean;
  readonly stateLabel: string;
  readonly connectivity: string;
  readonly lastSyncAt: string;
  readonly technicianName: string;
  readonly history: readonly DeviceEvent[];

  constructor(props: DeviceProps) {
    this.id = props.id;
    this.code = props.code;
    this.name = props.name;
    this.description = props.description;
    this.kind = props.kind;
    this.roomId = props.roomId;
    this.roomName = props.roomName;
    this.placement = props.placement;
    this.power = props.power;
    this.online = props.online;
    this.stateLabel = props.stateLabel;
    this.connectivity = props.connectivity;
    this.lastSyncAt = props.lastSyncAt;
    this.technicianName = props.technicianName;
    this.history = props.history;
  }

  /** Whether the device has ever reported to the platform. */
  get hasReported(): boolean {
    return this.lastSyncAt !== NEVER_SYNCED;
  }

  get batteryLevel(): number | null {
    return this.power.type === 'battery' ? this.power.level : null;
  }

  get hasLowBattery(): boolean {
    const level = this.batteryLevel;
    return level !== null && level < LOW_BATTERY;
  }

  get health(): DeviceHealth {
    if (!this.online) return 'offline';
    return this.hasLowBattery ? 'attention' : 'operational';
  }
}

export interface Room {
  readonly id: string;
  readonly name: string;
  readonly description: string;
}

/** A local node of the home (voice or actuators) that links its devices with the platform. */
export interface HomeEdge {
  readonly id: string;
  readonly kind: 'voice' | 'actuators';
  readonly name: string;
  readonly description: string;
  /** online: reporting; offline: stopped reporting; unknown: has never reported. */
  readonly link: 'online' | 'offline' | 'unknown';
  readonly lastReportAt: string | null;
}

export interface HomeDevices {
  readonly rooms: readonly Room[];
  readonly devices: readonly Device[];
  /** The edges of the home; empty when the source does not know them. */
  readonly edges?: readonly HomeEdge[];
  /** Whether the home hub is reaching the platform, and when it last did. */
  readonly hubOnline: boolean;
  readonly hubLastContactAt: string;
  /** Since when the first silent edge stopped reporting; absent while online or unknown. */
  readonly offlineSince?: string | null;
  /** Events may still wait in an edge that has not synced them. */
  readonly mayHavePendingEvents?: boolean;
}

/** Without news from the home for this long, events may be waiting to sync. */
export const STALE_MINUTES = 15;

export interface HomeConnection {
  readonly online: boolean;
  /** Latest moment anything from the home was received. */
  readonly lastUpdateAt: string | null;
}

export function homeConnection(home: HomeDevices, now: Date = new Date()): HomeConnection {
  const lastUpdateAt = [home.hubLastContactAt, ...home.devices.map((device) => device.lastSyncAt)]
    .filter((at) => at !== NEVER_SYNCED).sort((a, b) => a.localeCompare(b)).at(-1) ?? null;
  const stale = lastUpdateAt === null || now.getTime() - new Date(lastUpdateAt).getTime() > STALE_MINUTES * 60_000;
  const allDown = home.devices.length > 0 && home.devices.every((device) => !device.online);
  return { online: home.hubOnline && !stale && !allDown, lastUpdateAt };
}

export interface HomeEvent extends DeviceEvent {
  readonly deviceId: string;
  readonly deviceName: string;
  readonly roomName: string;
}

/** Actions and alerts of every device, newest first. */
export function recentEvents(devices: readonly Device[], limit = 12): HomeEvent[] {
  return devices
    .flatMap((device) => device.history.map((event) => ({ ...event, deviceId: device.id, deviceName: device.name, roomName: device.roomName })))
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, limit);
}
