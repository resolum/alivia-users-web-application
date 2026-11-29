export type AssistanceErrorCode =
  | 'not_found'
  | 'forbidden'
  | 'conflict'
  | 'has_pending'
  | 'invitation_closed'
  | 'already_recorded'
  /** The chosen caregiver exists only in this browser, not in the backend. */
  | 'invalid_caregiver'
  /** The backend has no endpoint for this action yet. */
  | 'unavailable';

export class AssistanceApiError extends Error {
  readonly code: AssistanceErrorCode;
  /** The record that already exists, for `already_recorded`. */
  readonly existing: unknown;

  constructor(code: AssistanceErrorCode, existing: unknown = null) {
    super(code);
    this.code = code;
    this.existing = existing;
    this.name = 'AssistanceApiError';
  }
}
