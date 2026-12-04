/**
 * The RFI state machine. This table is the single source of truth: the server
 * refuses any transition that is not listed here, or that is attempted by the
 * wrong role, whatever the UI sends.
 *
 *   Draft -> Submitted -> Scheduled -> Inspected -> Approved | Rejected | Partly approved
 *
 * A Rejected RFI is not edited in place: `resubmit` creates a new revision of the
 * same number (PKG1/GSB/0042/R1) that starts life as Submitted.
 */
import { AppError } from '../errors';

export const STATUSES = [
  'DRAFT',
  'SUBMITTED',
  'SCHEDULED',
  'INSPECTED',
  'APPROVED',
  'REJECTED',
  'PARTLY_APPROVED',
] as const;
export type RfiStatus = (typeof STATUSES)[number];

export const ROLES = ['ADMIN', 'CONTRACTOR', 'ENGINEER', 'PM'] as const;
export type Role = (typeof ROLES)[number];

export const ACTIONS = ['submit', 'schedule', 'inspect', 'approve', 'reject', 'partly_approve', 'resubmit'] as const;
export type RfiAction = (typeof ACTIONS)[number];

interface Transition {
  from: RfiStatus;
  to: RfiStatus;
  role: Role;
}

export const TRANSITIONS: Record<RfiAction, Transition> = {
  submit: { from: 'DRAFT', to: 'SUBMITTED', role: 'CONTRACTOR' },
  schedule: { from: 'SUBMITTED', to: 'SCHEDULED', role: 'ENGINEER' },
  inspect: { from: 'SCHEDULED', to: 'INSPECTED', role: 'ENGINEER' },
  approve: { from: 'INSPECTED', to: 'APPROVED', role: 'ENGINEER' },
  reject: { from: 'INSPECTED', to: 'REJECTED', role: 'ENGINEER' },
  partly_approve: { from: 'INSPECTED', to: 'PARTLY_APPROVED', role: 'ENGINEER' },
  // The old revision stays Rejected; the new revision is created as Submitted.
  resubmit: { from: 'REJECTED', to: 'REJECTED', role: 'CONTRACTOR' },
};

/** Statuses that hold a stretch "open": they block an overlapping RFI on the same layer. */
export const OPEN_STATUSES: RfiStatus[] = ['SUBMITTED', 'SCHEDULED', 'INSPECTED'];
/** Statuses that count as "under inspection" on the strip view. */
export const UNDER_INSPECTION: RfiStatus[] = ['SUBMITTED', 'SCHEDULED', 'INSPECTED'];

export const STATUS_LABEL: Record<RfiStatus, string> = {
  DRAFT: 'Draft',
  SUBMITTED: 'Submitted',
  SCHEDULED: 'Scheduled',
  INSPECTED: 'Inspected',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  PARTLY_APPROVED: 'Partly approved',
};

const ACTION_LABEL: Record<RfiAction, string> = {
  submit: 'submit',
  schedule: 'schedule',
  inspect: 'record the inspection of',
  approve: 'approve',
  reject: 'reject',
  partly_approve: 'partly approve',
  resubmit: 'resubmit',
};

/**
 * Throws a clear error if `role` may not perform `action` on an RFI in `status`.
 * Returns the status the RFI moves to.
 */
export function assertTransition(status: RfiStatus, action: RfiAction, role: Role): RfiStatus {
  const t = TRANSITIONS[action];
  if (!t) throw new AppError(400, 'UNKNOWN_ACTION', `Unknown action "${action}"`);
  if (role !== t.role) {
    throw new AppError(
      403,
      'WRONG_ROLE',
      `Only a ${t.role.toLowerCase()} can ${ACTION_LABEL[action]} an RFI (you are signed in as ${role.toLowerCase()})`,
    );
  }
  if (status !== t.from) {
    throw new AppError(
      409,
      'INVALID_TRANSITION',
      `Cannot ${ACTION_LABEL[action]} an RFI that is ${STATUS_LABEL[status]}. This is only possible when it is ${STATUS_LABEL[t.from]}.`,
      { status, action, allowedFrom: t.from },
    );
  }
  return t.to;
}

/** Actions a given role could take on an RFI in `status` (used to draw buttons). */
export function availableActions(status: RfiStatus, role: Role): RfiAction[] {
  return ACTIONS.filter((a) => TRANSITIONS[a].from === status && TRANSITIONS[a].role === role);
}
