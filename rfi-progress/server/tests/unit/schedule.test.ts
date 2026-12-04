import { describe, expect, it } from 'vitest';
import { parsePlanCsv, plannedCumulativeKm, scheduleVariance } from '../../src/domain/schedule';

const rows = [
  { layerId: 1, month: '2026-10', plannedKm: 3 },
  { layerId: 1, month: '2026-11', plannedKm: 3 },
  { layerId: 1, month: '2026-12', plannedKm: 3 },
];
const ist = (d: string) => new Date(`${d}T00:00:00+05:30`);

describe('planned cumulative km', () => {
  it('is 0 before the plan and the full total after it', () => {
    expect(plannedCumulativeKm(rows, ist('2026-09-15'))).toBe(0);
    expect(plannedCumulativeKm(rows, ist('2027-02-01'))).toBe(9);
  });
  it('grows linearly through a month', () => {
    expect(plannedCumulativeKm(rows, ist('2026-11-01'))).toBeCloseTo(3, 6);
    expect(plannedCumulativeKm(rows, ist('2026-11-16'))).toBeCloseTo(4.5, 6);
  });
});

describe('days behind / ahead', () => {
  it('behind: the plan passed our actual km that many days ago', () => {
    // On 1 Dec the plan expects 6 km. We have 4.5 km, which the plan reached on 16 Nov.
    const v = scheduleVariance(rows, 4.5, ist('2026-12-01'));
    expect(v.status).toBe('BEHIND');
    expect(v.days).toBe(15);
  });
  it('ahead: the plan will only reach our actual km in that many days', () => {
    const v = scheduleVariance(rows, 7.5, ist('2026-12-01'));
    expect(v.status).toBe('AHEAD');
    expect(v.days).toBe(15);
  });
  it('on track when equal', () => {
    expect(scheduleVariance(rows, 6, ist('2026-12-01')).status).toBe('ON_TRACK');
  });
  it('no plan', () => {
    expect(scheduleVariance([], 1, ist('2026-12-01')).status).toBe('NO_PLAN');
  });
  it('nothing done while the plan has started', () => {
    const v = scheduleVariance(rows, 0, ist('2026-10-11'));
    expect(v.status).toBe('BEHIND');
    expect(v.days).toBe(10);
  });
});

describe('plan CSV', () => {
  const codes = new Map([['GSB', 3], ['WMM', 4]]);
  it('parses rows', () => {
    const r = parsePlanCsv('month,layer,planned_km\n2026-11,GSB,1.5\n2026-11,wmm,0.5\n', codes);
    expect(r.errors).toEqual([]);
    expect(r.rows).toEqual([
      { layerId: 3, month: '2026-11', plannedKm: 1.5 },
      { layerId: 4, month: '2026-11', plannedKm: 0.5 },
    ]);
  });
  it('reports every bad row by number', () => {
    const r = parsePlanCsv('month,layer,planned_km\n2026-13,GSB,1\n2026-11,XYZ,1\n2026-11,GSB,-2\n2026-11,GSB,1\n2026-11,GSB,1', codes);
    expect(r.errors).toEqual([
      'Row 2: month "2026-13" must look like 2026-09',
      'Row 3: unknown layer "XYZ"',
      'Row 4: planned_km "-2" must be a number of 0 or more',
      'Row 6: GSB for 2026-11 appears twice',
    ]);
  });
  it('needs a header', () => {
    expect(parsePlanCsv('2026-11,GSB,1', codes).errors[0]).toMatch(/header/);
  });
});
