/**
 * Planned against actual.
 *
 * The monthly plan says how many km of each layer should be finished in each
 * month. Planned cumulative km grows linearly through each month (so the line
 * is smooth, not a staircase). "Days behind" answers: on what date did the plan
 * expect us to be past the km we have actually done today? The gap between that
 * date and today is how far behind the layer is. If we have done more than the
 * plan expects today, the layer is ahead by the number of days until the plan
 * catches up.
 */
const IST_OFFSET_MS = 330 * 60_000;
const DAY = 86400_000;

export interface PlanRow {
  layerId: number;
  month: string; // YYYY-MM
  plannedKm: number;
}

/** Start of a month, at 00:00 IST, as a Date. */
export function monthStart(month: string): Date {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 1) - IST_OFFSET_MS);
}

export function nextMonth(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
}

export function plannedCumulativeKm(rows: PlanRow[], at: Date): number {
  let total = 0;
  for (const r of rows) {
    const s = monthStart(r.month).getTime();
    const e = monthStart(nextMonth(r.month)).getTime();
    const t = at.getTime();
    if (t >= e) total += r.plannedKm;
    else if (t > s) total += (r.plannedKm * (t - s)) / (e - s);
  }
  return total;
}

export interface Schedule {
  status: 'NO_PLAN' | 'ON_TRACK' | 'BEHIND' | 'AHEAD';
  days: number;
  plannedKmToday: number;
}

export function scheduleVariance(rows: PlanRow[], actualKm: number, today: Date): Schedule {
  if (rows.length === 0) return { status: 'NO_PLAN', days: 0, plannedKmToday: 0 };
  const plannedToday = plannedCumulativeKm(rows, today);
  const eps = 0.0005; // half a metre
  const months = [...rows].sort((a, b) => a.month.localeCompare(b.month));
  const planStart = monthStart(months[0].month).getTime();
  const planEnd = monthStart(nextMonth(months[months.length - 1].month)).getTime();

  // The planned curve never goes down, so the moment it first reaches a given km
  // can be found exactly with a binary search (to the second).
  const firstTimeReaching = (km: number, lo: number, hi: number): number => {
    while (hi - lo > 1000) {
      const mid = lo + (hi - lo) / 2;
      if (plannedCumulativeKm(rows, new Date(mid)) >= km - eps) hi = mid;
      else lo = mid;
    }
    return hi;
  };

  if (actualKm + eps < plannedToday) {
    // Behind: the plan expected to be where we are now on date t.
    const t = actualKm <= eps ? firstPlannedWork(rows) : firstTimeReaching(actualKm, planStart, today.getTime());
    return { status: 'BEHIND', days: Math.max(1, Math.round((today.getTime() - t) / DAY)), plannedKmToday: plannedToday };
  }
  if (actualKm > plannedToday + eps) {
    // Ahead: the plan only expects to reach our actual km on date t.
    const t = actualKm >= plannedCumulativeKm(rows, new Date(planEnd)) ? planEnd : firstTimeReaching(actualKm, today.getTime(), planEnd);
    return { status: 'AHEAD', days: Math.max(1, Math.round((t - today.getTime()) / DAY)), plannedKmToday: plannedToday };
  }
  return { status: 'ON_TRACK', days: 0, plannedKmToday: plannedToday };
}

/** Start of the first month in which the plan has any work for this layer. */
function firstPlannedWork(rows: PlanRow[]): number {
  const months = rows.filter((r) => r.plannedKm > 0).map((r) => r.month).sort();
  return months.length ? monthStart(months[0]).getTime() : Date.now();
}

/** Sample dates for a progress-over-time chart: every 7 days from start to end, plus end. */
export function weeklyDates(start: Date, end: Date): Date[] {
  const out: Date[] = [];
  for (let t = start.getTime(); t < end.getTime(); t += 7 * DAY) out.push(new Date(t));
  out.push(end);
  return out;
}

/**
 * Parse an uploaded plan. Accepts CSV with a header row: month,layer,planned_km
 * e.g. "2026-09,GSB,1.5". Returns rows and a list of readable errors.
 */
export function parsePlanCsv(
  text: string,
  layerCodes: Map<string, number>,
): { rows: PlanRow[]; errors: string[] } {
  const errors: string[] = [];
  const rows: PlanRow[] = [];
  const lines = text.replace(/\r/g, '').split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return { rows, errors: ['The file is empty'] };
  const header = lines[0].toLowerCase().split(',').map((h) => h.trim());
  const iMonth = header.indexOf('month');
  const iLayer = header.indexOf('layer');
  const iKm = header.findIndex((h) => h === 'planned_km' || h === 'km');
  if (iMonth < 0 || iLayer < 0 || iKm < 0) {
    return { rows, errors: ['The first row must be a header: month,layer,planned_km'] };
  }
  const seen = new Set<string>();
  for (const [idx, line] of lines.slice(1).entries()) {
    const n = idx + 2;
    const cells = line.split(',').map((c) => c.trim());
    const month = cells[iMonth];
    const code = (cells[iLayer] ?? '').toUpperCase();
    const km = Number(cells[iKm]);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month ?? '')) {
      errors.push(`Row ${n}: month "${month}" must look like 2026-09`);
      continue;
    }
    if (!layerCodes.has(code)) {
      errors.push(`Row ${n}: unknown layer "${cells[iLayer]}"`);
      continue;
    }
    if (cells[iKm] === undefined || cells[iKm] === '' || !Number.isFinite(km) || km < 0) {
      errors.push(`Row ${n}: planned_km "${cells[iKm] ?? ''}" must be a number of 0 or more`);
      continue;
    }
    const key = `${month}|${code}`;
    if (seen.has(key)) {
      errors.push(`Row ${n}: ${code} for ${month} appears twice`);
      continue;
    }
    seen.add(key);
    rows.push({ layerId: layerCodes.get(code)!, month, plannedKm: km });
  }
  return { rows, errors };
}
