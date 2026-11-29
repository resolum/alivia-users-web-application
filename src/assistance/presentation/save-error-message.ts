import { AssistanceApiError } from '../infrastructure/assistance-api-error.ts';

/** Tells the caregiver why a save was refused when the backend says so; otherwise the form's own message. */
export function saveErrorMessage(error: unknown, fallback: string): string {
  const code = error instanceof AssistanceApiError ? error.code : null;
  if (code === 'not_found') return 'Tu cuenta aún no tiene una persona asistida registrada. Regístrala para guardar estos datos.';
  if (code === 'invalid_caregiver') return 'Ese cuidador aún no está registrado en Alivia. Recarga la página y elige un cuidador de tu red de cuidado.';
  if (code === 'forbidden') return 'Tu cuenta no tiene permiso para cuidar a esta persona asistida.';
  return fallback;
}
