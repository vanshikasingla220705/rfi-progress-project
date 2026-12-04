export const STATUS_LABEL: Record<string, string> = {
  DRAFT: 'Draft',
  SUBMITTED: 'Submitted',
  SCHEDULED: 'Scheduled',
  INSPECTED: 'Inspected',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  PARTLY_APPROVED: 'Partly approved',
};

export const STRIP_LABEL: Record<string, string> = {
  APPROVED: 'Approved',
  AT_RISK: 'At risk',
  UNDER_INSPECTION: 'Under inspection',
  REJECTED: 'Rejected or revoked',
  NOT_STARTED: 'Not started',
};

const dtf = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
const df = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' });

export const fmtDateTime = (d?: string | Date | null) => (d ? dtf.format(new Date(d)) : '-');
export const fmtDate = (d?: string | Date | null) => (d ? df.format(new Date(d)) : '-');
export const km = (m: number) => (m / 1000).toFixed(3);
export const metres = (m: number) => `${m.toLocaleString('en-IN')} m`;

export function hoursText(h: number | null | undefined): string {
  if (h === null || h === undefined) return '-';
  if (h < 48) return `${Math.round(h)} h`;
  return `${Math.floor(h / 24)} d ${Math.round(h % 24)} h`;
}

export function scheduleText(s: { status: string; days: number }): string {
  if (s.status === 'BEHIND') return `${s.days} ${s.days === 1 ? 'day' : 'days'} behind`;
  if (s.status === 'AHEAD') return `${s.days} ${s.days === 1 ? 'day' : 'days'} ahead`;
  if (s.status === 'ON_TRACK') return 'On plan';
  return 'No plan';
}

/** Local datetime-local input value in IST */
export function istInputValue(d: Date): string {
  const ist = new Date(d.getTime() + 330 * 60_000);
  return ist.toISOString().slice(0, 16);
}
export function fromIstInput(v: string): string {
  return new Date(`${v}:00+05:30`).toISOString();
}
