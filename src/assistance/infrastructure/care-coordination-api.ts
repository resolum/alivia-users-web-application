import { addDays, toIsoDate } from '@/shared/domain/model/valueobjects/relative-time.ts';
import { BaseApi } from '@/shared/infrastructure/base-api.ts';
import { respond } from '@/shared/infrastructure/local-collection.ts';
import type { AssignShiftCommand } from '../domain/model/assign-shift.command.ts';
import { CareShift, shiftConflicts, type CareShiftProps } from '../domain/model/care-shift.entity.ts';
import type { Caregiver } from '../domain/model/caregiver.entity.ts';
import { Handover, type HandoverProps } from '../domain/model/handover.entity.ts';
import {
  dosesFor,
  MedicationAdministration,
  type RecordAdministrationCommand,
} from '../domain/model/medication-administration.entity.ts';
import { MedicationSchedule, type MedicationScheduleProps } from '../domain/model/medication-schedule.entity.ts';
import type {
  ScheduleMedicationCommand,
  SuspendMedicationCommand,
  UpdateMedicationCommand,
} from '../domain/model/medication.commands.ts';
import { AssistanceApiError, type AssistanceErrorCode } from './assistance-api-error.ts';
import { careAgendaApi, isCareAgendaConfigured } from './care-agenda-api.ts';
import { activities } from './assistance.local-data.ts';
import { administrations, handovers, medications, shifts } from './care-coordination.local-data.ts';

const BASE_URL = import.meta.env.VITE_API_BASE_URL ?? '';
const MEDICATIONS_PATH = import.meta.env.VITE_MEDICATIONS_ENDPOINT_PATH ?? 'medications';
const SHIFTS_PATH = import.meta.env.VITE_SHIFTS_ENDPOINT_PATH ?? 'shifts';
const HANDOVERS_PATH = import.meta.env.VITE_HANDOVERS_ENDPOINT_PATH ?? 'handovers';

async function toApiError(responseOrStatus: Response | number): Promise<AssistanceApiError> {
  if (typeof responseOrStatus === 'number') {
    if (responseOrStatus === 403) return new AssistanceApiError('forbidden');
    if (responseOrStatus === 404) return new AssistanceApiError('not_found');
    if (responseOrStatus === 409) return new AssistanceApiError('already_recorded');
    return new AssistanceApiError('conflict');
  }
  try {
    const data = await responseOrStatus.json();
    if (data && typeof data === 'object' && typeof data.code === 'string') {
      return new AssistanceApiError(data.code as AssistanceErrorCode);
    }
  } catch {
    // Ignore JSON parsing errors when response has no body or invalid format
  }
  if (responseOrStatus.status === 403) return new AssistanceApiError('forbidden');
  if (responseOrStatus.status === 404) return new AssistanceApiError('not_found');
  if (responseOrStatus.status === 409) return new AssistanceApiError('conflict');
  return new AssistanceApiError('conflict');
}

export interface HandoverSummary {
  readonly attended: readonly string[];
  readonly pending: readonly string[];
}

export interface CareCoordinationApi {
  readonly isSample: boolean;
  listShifts(from: Date, to: Date): Promise<CareShift[]>;
  /** Rejects with `conflict` when the shift coincides with another responsibility and `allowConflict` is false. */
  saveShift(command: AssignShiftCommand, caregiverName: string, allowConflict: boolean): Promise<CareShift>;
  deleteShift(shiftId: string): Promise<void>;
  listHandovers(): Promise<Handover[]>;
  requestHandover(fromShiftId: string, toShiftId: string, summary: HandoverSummary): Promise<Handover>;
  /**
   * `summary` is the outgoing shift as it stands when the relief is confirmed.
   * A substitute's acceptance hands them the shift and its open activities and doses.
   */
  answerHandover(handoverId: string, accept: boolean, actor: Caregiver, summary: HandoverSummary): Promise<Handover>;
  /** Asks another caregiver to take the shift; nothing moves until they accept. */
  proposeSubstitute(handoverId: string, substitute: Caregiver, actor: Caregiver): Promise<Handover>;
  markEscalated(handoverId: string): Promise<Handover>;
  listMedications(): Promise<MedicationSchedule[]>;
  scheduleMedication(command: ScheduleMedicationCommand, caregiver: Caregiver, actor: Caregiver): Promise<MedicationSchedule>;
  updateMedication(command: UpdateMedicationCommand, actor: Caregiver): Promise<MedicationSchedule>;
  suspendMedication(command: SuspendMedicationCommand, actor: Caregiver): Promise<MedicationSchedule>;
  assignMedicationResponsible(scheduleId: string, caregiver: Caregiver, actor: Caregiver): Promise<MedicationSchedule>;
  listAdministrations(from: Date, to: Date): Promise<MedicationAdministration[]>;
  recordAdministration(command: RecordAdministrationCommand, actor: Caregiver): Promise<MedicationAdministration>;
  markAlerted(administrationId: string): Promise<MedicationAdministration>;
}

function require<T extends { readonly id: string }>(collection: { find(id: string): T | undefined }, id: string): T {
  const found = collection.find(id);
  if (!found) throw new AssistanceApiError('not_found');
  return found;
}

function allow(ok: boolean) {
  if (!ok) throw new AssistanceApiError('forbidden');
}

function administrationsBetween(from: Date, to: Date): MedicationAdministration[] {
  const schedules = medications.all().map((props) => new MedicationSchedule(props));
  const stored = new Map(administrations.all().map((item) => [item.id, item]));
  const days = Math.round((to.getTime() - from.getTime()) / 86_400_000);
  const derived = Array.from({ length: days + 1 }, (_, index) => dosesFor(schedules, addDays(from, index))).flat();
  // Recorded doses win over the derived ones, even if the plan changed afterwards.
  const merged = new Map(derived.map((item) => [item.id, stored.get(item.id) ?? item]));
  for (const item of stored.values()) {
    const date = new Date(item.scheduledAt);
    if (date >= from && date < addDays(to, 1)) merged.set(item.id, item);
  }
  return [...merged.values()].map((props) => new MedicationAdministration(props));
}

/**
 * What still ties a caregiver to the household: running or future shifts,
 * open activities, medication schedules and reliefs. Removal waits for these.
 */
export function pendingDutiesOf(caregiverId: string, now: Date = new Date()): string[] {
  const duties: string[] = [];
  const ownShifts = shifts.all().filter((shift) => shift.caregiverId === caregiverId && new Date(shift.endsAt) > now);
  if (ownShifts.length) duties.push(`${ownShifts.length} turno(s) actuales o futuros`);
  const openActivities = activities.all().filter((item) => item.caregiverId === caregiverId && item.status === 'scheduled');
  if (openActivities.length) duties.push(`${openActivities.length} actividad(es) sin confirmar`);
  const today = toIsoDate(now);
  const plans = medications
    .all()
    .map((props) => new MedicationSchedule(props))
    .filter((plan) => plan.caregiverId === caregiverId && ['active', 'upcoming'].includes(plan.statusOn(today)));
  if (plans.length) duties.push(`Responsable de ${plans.map((plan) => plan.medication).join(', ')}`);
  const reliefs = handovers
    .all()
    .map((props) => new Handover(props))
    .filter((item) => item.isOpen && (item.fromCaregiverId === caregiverId || item.toCaregiverId === caregiverId));
  if (reliefs.length) duties.push(`${reliefs.length} relevo(s) sin confirmar`);
  const overdue = administrationsBetween(addDays(now, -2), now).filter(
    (item) => item.responsibleId === caregiverId && item.stateAt(now) === 'overdue',
  );
  if (overdue.length) duties.push(`${overdue.length} alerta(s) de medicación sin atender`);
  return duties;
}

/** The shift, with its open activities and unrecorded doses, passes to `substitute`. */
function reassignShift(shiftId: string, substitute: Caregiver) {
  const toShift = require(shifts, shiftId);
  const start = new Date(toShift.startsAt);
  const end = new Date(toShift.endsAt);
  shifts.save({ ...toShift, caregiverId: substitute.id, caregiverName: substitute.fullName });
  for (const item of activities.all()) {
    const at = new Date(`${item.date}T${item.time}:00`);
    if (item.status === 'scheduled' && item.caregiverId === toShift.caregiverId && at >= start && at < end) {
      activities.save({ ...item, caregiverId: substitute.id, caregiverName: substitute.fullName });
    }
  }
  for (const dose of administrationsBetween(start, end)) {
    const at = new Date(dose.scheduledAt);
    if (!dose.isFinal && dose.responsibleId === toShift.caregiverId && at >= start && at < end) {
      administrations.save({ ...dose.toProps(), responsibleId: substitute.id, responsibleName: substitute.fullName });
    }
  }
}

/**
 * shortcut: the shifts, handover and medication contracts are pending, so this
 * port runs in the browser with example data. The permission checks here
 * mirror what the backend must enforce; add the HTTP adapter next to it.
 */
const localCareCoordinationApi: CareCoordinationApi = {
  isSample: true,

  listShifts: async (from, to) => {
    const found = shifts.all().filter((shift) => new Date(shift.endsAt) > from && new Date(shift.startsAt) < to);
    return (await respond(found)).map((props) => new CareShift(props));
  },

  saveShift: async (command, caregiverName, allowConflict) => {
    const all = shifts.all().map((props) => new CareShift(props));
    const conflicts = shiftConflicts(
      { id: command.shiftId, caregiverId: command.values.caregiverId, start: command.start, end: command.end },
      all,
    );
    if (conflicts.length > 0 && !allowConflict) throw new AssistanceApiError('conflict');
    const saved = shifts.save({
      id: command.shiftId ?? crypto.randomUUID(),
      caregiverId: command.values.caregiverId,
      caregiverName,
      startsAt: command.start.toISOString(),
      endsAt: command.end.toISOString(),
      notes: command.values.notes,
    });
    return new CareShift(await respond(saved));
  },

  deleteShift: async (shiftId) => {
    if (handovers.all().some((item) => new Handover(item).isOpen && (item.fromShiftId === shiftId || item.toShiftId === shiftId))) {
      throw new AssistanceApiError('has_pending');
    }
    shifts.replaceAll(shifts.all().filter((shift) => shift.id !== shiftId));
    return respond(undefined);
  },

  listHandovers: async () => (await respond(handovers.all())).map((props) => new Handover(props)),

  requestHandover: async (fromShiftId, toShiftId, summary) => {
    // The board and the background check may both open it; the first one wins.
    const existing = handovers.all().find((item) => item.fromShiftId === fromShiftId);
    if (existing) return new Handover(await respond(existing));
    const from = require(shifts, fromShiftId);
    const to = require(shifts, toShiftId);
    const saved = handovers.save({
      id: crypto.randomUUID(),
      fromShiftId,
      toShiftId,
      fromCaregiverId: from.caregiverId,
      fromCaregiverName: from.caregiverName,
      toCaregiverId: to.caregiverId,
      toCaregiverName: to.caregiverName,
      status: 'pending',
      requestedAt: new Date().toISOString(),
      respondedAt: null,
      escalatedAt: null,
      attended: summary.attended,
      pending: summary.pending,
    });
    return new Handover(await respond(saved));
  },

  answerHandover: async (handoverId, accept, actor, summary) => {
    const current = require(handovers, handoverId);
    // Only the incoming caregiver can take or refuse the relief.
    allow(actor.id === current.toCaregiverId);
    const handover = new Handover(current);
    if (handover.status !== 'pending') throw new AssistanceApiError('already_recorded');
    if (accept && handover.substitute) reassignShift(current.toShiftId, actor);
    const saved = handovers.save({
      ...current,
      ...(accept ? summary : {}),
      status: accept ? (handover.substitute ? 'reassigned' : 'accepted') : 'declined',
      respondedAt: new Date().toISOString(),
    });
    return new Handover(await respond(saved));
  },

  proposeSubstitute: async (handoverId, substitute, actor) => {
    const current = require(handovers, handoverId);
    allow(actor.isPrincipal || actor.id === current.fromCaregiverId);
    if (!new Handover(current).isOpen) throw new AssistanceApiError('already_recorded');
    const saved = handovers.save({
      ...current,
      status: 'pending',
      substitute: true,
      toCaregiverId: substitute.id,
      toCaregiverName: substitute.fullName,
      respondedAt: null,
    });
    return new Handover(await respond(saved));
  },

  markEscalated: async (handoverId) => {
    const saved = handovers.save({ ...require(handovers, handoverId), escalatedAt: new Date().toISOString() });
    return new Handover(await respond(saved));
  },

  listMedications: async () => (await respond(medications.all())).map((props) => new MedicationSchedule(props)),

  scheduleMedication: async (command, caregiver, actor) => {
    allow(actor.can('manage_medications'));
    // The responsible must be authorized to record the doses they will give.
    allow(caregiver.can('record_medications'));
    const { medication, dose, times, frequency, startDate, endDate, assistedPersonId, indicationRef } = command.values;
    const props: MedicationScheduleProps = {
      id: crypto.randomUUID(),
      medication,
      assistedPersonId,
      caregiverId: caregiver.id,
      caregiverName: caregiver.fullName,
      startDate,
      endDate: endDate || null,
      revisions: [
        {
          effectiveFrom: startDate,
          dose,
          times,
          frequency: frequency || 'daily',
          indicationRef,
          recordedAt: new Date().toISOString(),
          recordedByName: actor.fullName,
        },
      ],
      suspension: null,
    };
    return new MedicationSchedule(await respond(medications.save(props)));
  },

  updateMedication: async (command, actor) => {
    allow(actor.can('manage_medications'));
    const current = require(medications, command.scheduleId);
    const { dose, times, frequency, effectiveFrom, indicationRef } = command.values;
    // Every earlier version stays; the new one wins from its date on.
    const saved = medications.save({
      ...current,
      revisions: [
        ...current.revisions,
        { effectiveFrom, dose, times, frequency: frequency || 'daily', indicationRef, recordedAt: new Date().toISOString(), recordedByName: actor.fullName },
      ],
    });
    return new MedicationSchedule(await respond(saved));
  },

  suspendMedication: async (command, actor) => {
    allow(actor.can('manage_medications'));
    const current = require(medications, command.scheduleId);
    const saved = medications.save({
      ...current,
      suspension: { from: command.from, source: command.source, recordedAt: new Date().toISOString(), recordedByName: actor.fullName },
    });
    return new MedicationSchedule(await respond(saved));
  },

  assignMedicationResponsible: async (scheduleId, caregiver, actor) => {
    allow(actor.can('manage_medications'));
    allow(caregiver.can('record_medications'));
    // Doses already recorded keep who was responsible then; the coming ones follow the new caregiver.
    const saved = medications.save({ ...require(medications, scheduleId), caregiverId: caregiver.id, caregiverName: caregiver.fullName });
    return new MedicationSchedule(await respond(saved));
  },

  listAdministrations: async (from, to) => respond(administrationsBetween(from, to).map((item) => item.toProps())).then((list) =>
    list.map((props) => new MedicationAdministration(props)),
  ),

  recordAdministration: async (command, actor) => {
    allow(actor.can('record_medications'));
    const [, scheduledAt] = command.administrationId.split('@');
    const day = new Date(scheduledAt);
    const found = administrationsBetween(day, day).find((item) => item.id === command.administrationId);
    if (!found) throw new AssistanceApiError('not_found');
    if (found.isFinal) throw new AssistanceApiError('already_recorded', found);
    const saved = administrations.save({
      ...found.toProps(),
      result: command.result,
      reason: command.result === 'omitted' ? command.reason : null,
      recordedAt: new Date().toISOString(),
      recordedByName: actor.fullName,
    });
    return new MedicationAdministration(await respond(saved));
  },

  markAlerted: async (administrationId) => {
    const [, scheduledAt] = administrationId.split('@');
    const day = new Date(scheduledAt);
    const found = administrationsBetween(day, day).find((item) => item.id === administrationId);
    if (!found) throw new AssistanceApiError('not_found');
    const saved = administrations.save({ ...found.toProps(), alertedAt: new Date().toISOString() });
    return new MedicationAdministration(await respond(saved));
  },
};

/** Overdue alerts raised this session; the backend does not store them, so they are not raised twice. */
const alertedDoses = new Map<string, string>();

const withAlert = (item: MedicationAdministration) => {
  const at = alertedDoses.get(item.id);
  return at ? new MedicationAdministration({ ...item.toProps(), alertedAt: at }) : item;
};

/**
 * Connected to backend care-agenda, shifts, handovers and medication management endpoints.
 */
const backendDosesApi: CareCoordinationApi = {
  ...localCareCoordinationApi,
  isSample: false,

  listShifts: async (from, to) => {
    try {
      const url = `${BASE_URL}/${SHIFTS_PATH}?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`;
      const response = await BaseApi.request(url, { method: 'GET' }, { authenticated: true });
      if (response.ok) {
        const data = (await response.json()) as CareShiftProps[];
        return data.map((props) => new CareShift(props));
      }
    } catch (e) {
      console.warn('Failed to list shifts from backend, using fallback', e);
    }
    return localCareCoordinationApi.listShifts(from, to);
  },

  saveShift: async (command, caregiverName, allowConflict) => {
    // The backend parses both ids as numbers and answers 400 otherwise; local ids ("cg-...", "sh-...") are sample data.
    const numeric = (id: string | null) => id !== null && /^\d+$/.test(id);
    if (!numeric(command.values.caregiverId)) throw new AssistanceApiError('invalid_caregiver');
    try {
      const body = {
        shiftId: numeric(command.shiftId) ? command.shiftId : null,
        caregiverId: command.values.caregiverId,
        caregiverName,
        startsAt: command.start.toISOString(),
        endsAt: command.end.toISOString(),
        notes: command.values.notes,
        allowConflict,
      };
      const response = await BaseApi.request(
        `${BASE_URL}/${SHIFTS_PATH}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
        { authenticated: true },
      );
      if (!response.ok) {
        throw await toApiError(response);
      }
      const data = (await response.json()) as CareShiftProps;
      return new CareShift(data);
    } catch (e) {
      if (e instanceof AssistanceApiError) throw e;
      console.warn('Failed to save shift on backend, using fallback', e);
      return localCareCoordinationApi.saveShift(command, caregiverName, allowConflict);
    }
  },

  deleteShift: async (shiftId) => {
    try {
      const response = await BaseApi.request(
        `${BASE_URL}/${SHIFTS_PATH}/${encodeURIComponent(shiftId)}`,
        { method: 'DELETE' },
        { authenticated: true },
      );
      if (!response.ok) {
        throw await toApiError(response);
      }
      return;
    } catch (e) {
      if (e instanceof AssistanceApiError) throw e;
      console.warn('Failed to delete shift on backend, using fallback', e);
      return localCareCoordinationApi.deleteShift(shiftId);
    }
  },

  listHandovers: async () => {
    try {
      const response = await BaseApi.request(`${BASE_URL}/${HANDOVERS_PATH}`, { method: 'GET' }, { authenticated: true });
      if (response.ok) {
        const data = (await response.json()) as HandoverProps[];
        return data.map((props) => new Handover(props));
      }
    } catch (e) {
      console.warn('Failed to list handovers from backend, using fallback', e);
    }
    return localCareCoordinationApi.listHandovers();
  },

  requestHandover: async (fromShiftId, toShiftId, summary) => {
    if (fromShiftId.startsWith('sh-') || toShiftId.startsWith('sh-')) {
      return localCareCoordinationApi.requestHandover(fromShiftId, toShiftId, summary);
    }
    try {
      const body = {
        fromShiftId,
        toShiftId,
        attended: summary.attended,
        pending: summary.pending,
      };
      const response = await BaseApi.request(
        `${BASE_URL}/${HANDOVERS_PATH}/request`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
        { authenticated: true },
      );
      if (!response.ok) {
        throw await toApiError(response);
      }
      const data = (await response.json()) as HandoverProps;
      return new Handover(data);
    } catch (e) {
      if (e instanceof AssistanceApiError) throw e;
      console.warn('Failed to request handover on backend, using fallback', e);
      return localCareCoordinationApi.requestHandover(fromShiftId, toShiftId, summary);
    }
  },

  answerHandover: async (handoverId, accept, actor, summary) => {
    if (handoverId.startsWith('ho-')) {
      return localCareCoordinationApi.answerHandover(handoverId, accept, actor, summary);
    }
    try {
      const body = {
        accept,
        actorId: actor.id,
        actorName: actor.fullName,
        attended: summary.attended,
        pending: summary.pending,
      };
      const response = await BaseApi.request(
        `${BASE_URL}/${HANDOVERS_PATH}/${encodeURIComponent(handoverId)}/answer`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
        { authenticated: true },
      );
      if (!response.ok) {
        throw await toApiError(response);
      }
      const data = (await response.json()) as HandoverProps;
      return new Handover(data);
    } catch (e) {
      if (e instanceof AssistanceApiError) throw e;
      console.warn('Failed to answer handover on backend, using fallback', e);
      return localCareCoordinationApi.answerHandover(handoverId, accept, actor, summary);
    }
  },

  proposeSubstitute: async (handoverId, substitute, actor) => {
    if (handoverId.startsWith('ho-')) {
      return localCareCoordinationApi.proposeSubstitute(handoverId, substitute, actor);
    }
    try {
      const body = {
        substituteCaregiverId: substitute.id,
        substituteCaregiverName: substitute.fullName,
        actorId: actor.id,
      };
      const response = await BaseApi.request(
        `${BASE_URL}/${HANDOVERS_PATH}/${encodeURIComponent(handoverId)}/substitute`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
        { authenticated: true },
      );
      if (!response.ok) {
        throw await toApiError(response);
      }
      const data = (await response.json()) as HandoverProps;
      return new Handover(data);
    } catch (e) {
      if (e instanceof AssistanceApiError) throw e;
      console.warn('Failed to propose substitute on backend, using fallback', e);
      return localCareCoordinationApi.proposeSubstitute(handoverId, substitute, actor);
    }
  },

  markEscalated: async (handoverId) => {
    if (handoverId.startsWith('ho-')) {
      return localCareCoordinationApi.markEscalated(handoverId);
    }
    try {
      const response = await BaseApi.request(
        `${BASE_URL}/${HANDOVERS_PATH}/${encodeURIComponent(handoverId)}/escalate`,
        { method: 'POST' },
        { authenticated: true },
      );
      if (!response.ok) {
        throw await toApiError(response);
      }
      const data = (await response.json()) as HandoverProps;
      return new Handover(data);
    } catch (e) {
      if (e instanceof AssistanceApiError) throw e;
      console.warn('Failed to mark handover escalated on backend, using fallback', e);
      return localCareCoordinationApi.markEscalated(handoverId);
    }
  },

  listMedications: async () => {
    const response = await BaseApi.request(`${BASE_URL}/${MEDICATIONS_PATH}`, { method: 'GET' }, { authenticated: true });
    if (!response.ok) throw await toApiError(response);
    const data = (await response.json()) as MedicationScheduleProps[];
    return data.map((props) => new MedicationSchedule(props));
  },

  scheduleMedication: async (command, caregiver, actor) => {
    allow(actor.can('manage_medications'));
    allow(caregiver.can('record_medications'));
    const { medication, dose, times, frequency, startDate, endDate, assistedPersonId, indicationRef } = command.values;
    const body = {
      medication,
      dose,
      times,
      frequency: frequency || 'daily',
      startDate,
      endDate: endDate || null,
      caregiverId: Number(caregiver.id) || null,
      assistedPersonId: Number(assistedPersonId) || null,
      indicationRef,
    };
    // A non-numeric id is the sample person shown while the account has none in the backend.
    if (!/^\d+$/.test(String(assistedPersonId))) throw new AssistanceApiError('not_found');
    const url = `${BASE_URL}/assisted-persons/${encodeURIComponent(assistedPersonId)}/${MEDICATIONS_PATH}`;
    const response = await BaseApi.request(
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
      { authenticated: true },
    );
    if (!response.ok) throw await toApiError(response);
    const data = (await response.json()) as MedicationScheduleProps;
    return new MedicationSchedule(data);
  },

  updateMedication: async (command, actor) => {
    allow(actor.can('manage_medications'));
    const { dose, times, frequency, effectiveFrom, indicationRef } = command.values;
    const body = {
      dose,
      times,
      frequency: frequency || 'daily',
      effectiveFrom,
      indicationRef,
    };
    const url = `${BASE_URL}/${MEDICATIONS_PATH}/${encodeURIComponent(command.scheduleId)}`;
    const response = await BaseApi.request(
      url,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
      { authenticated: true },
    );
    if (!response.ok) throw await toApiError(response);
    const data = (await response.json()) as MedicationScheduleProps;
    return new MedicationSchedule(data);
  },

  suspendMedication: async (command, actor) => {
    allow(actor.can('manage_medications'));
    const body = {
      from: command.from,
      source: command.source,
    };
    const url = `${BASE_URL}/${MEDICATIONS_PATH}/${encodeURIComponent(command.scheduleId)}/suspend`;
    const response = await BaseApi.request(
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
      { authenticated: true },
    );
    if (!response.ok) throw await toApiError(response);
    const data = (await response.json()) as MedicationScheduleProps;
    return new MedicationSchedule(data);
  },

  assignMedicationResponsible: async (scheduleId, caregiver, actor) => {
    allow(actor.can('manage_medications'));
    allow(caregiver.can('record_medications'));
    const body = {
      caregiverId: Number(caregiver.id) || null,
    };
    const url = `${BASE_URL}/${MEDICATIONS_PATH}/${encodeURIComponent(scheduleId)}/responsible`;
    const response = await BaseApi.request(
      url,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
      { authenticated: true },
    );
    if (!response.ok) throw await toApiError(response);
    const data = (await response.json()) as MedicationScheduleProps;
    return new MedicationSchedule(data);
  },

  listAdministrations: async (from, to) =>
    (await careAgendaApi.listAdministrations(toIsoDate(from), toIsoDate(to))).map(withAlert),

  recordAdministration: async (command, actor) => {
    allow(actor.can('record_medications'));
    const saved = await careAgendaApi.recordOutcome(command.administrationId, command.result, command.reason);
    return new MedicationAdministration({ ...saved.toProps(), recordedByName: actor.fullName });
  },

  markAlerted: async (administrationId) => {
    alertedDoses.set(administrationId, new Date().toISOString());
    return withAlert(await careAgendaApi.getAdministration(administrationId));
  },
};

export function getCareCoordinationApi(): CareCoordinationApi {
  return isCareAgendaConfigured() ? backendDosesApi : localCareCoordinationApi;
}
