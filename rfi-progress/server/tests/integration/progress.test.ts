import { beforeAll, describe, expect, it } from 'vitest';
import { clock } from '../../src/clock';
import { approved, as, freshDb, raise, resetTokens } from './helpers';

beforeAll(async () => {
  await freshDb();
  resetTokens();
  clock.setNow(new Date('2026-10-01T10:00:00+05:30'));
  await approved(1, 'EMB', '0+000', '2+000');
  await approved(1, 'SG', '0+000', '1+000');
  clock.setNow(new Date('2026-11-25T10:00:00+05:30'));
  await approved(1, 'EMB', '2+000', '3+000');
  await raise('c1', 1, 'SG', '1+000', '1+500');
  clock.setNow(new Date('2026-12-02T10:00:00+05:30'));
});

describe('progress, plan and stuck stretches', () => {
  it('km as on any past date', async () => {
    const before = await as('pm').get('/api/packages/1/progress?asOf=2026-11-01');
    expect(before.body.layers.find((l: any) => l.code === 'EMB').doneKm).toBe(2);
    const now = await as('pm').get('/api/packages/1/progress');
    expect(now.body.layers.find((l: any) => l.code === 'EMB').doneKm).toBe(3);
  });

  it('strip view shows approved, under inspection and not started; clicking a stretch lists its RFIs', async () => {
    const strip = (await as('pm').get('/api/packages/1/strip')).body;
    const sg = strip.layers.find((l: any) => l.code === 'SG').segments;
    expect(sg.slice(0, 3).map((s: any) => [s.status, s.label])).toEqual([
      ['APPROVED', '0+000 to 1+000'],
      ['UNDER_INSPECTION', '1+000 to 1+500'],
      ['NOT_STARTED', '1+500 to 20+000'],
    ]);
    const click = (await as('pm').get('/api/packages/1/stretch?layer=SG&from=1000&to=1500')).body;
    expect(click.rfis.map((r: any) => r.status)).toEqual(['SUBMITTED']);
  });

  it('plan upload validates every row', async () => {
    const bad = await as('pm').post('/api/packages/1/plan', { csv: 'month,layer,planned_km\n2026-10,EMB,30\n2026-11,ABC,1' });
    expect(bad.status).toBe(422);
    expect(bad.body.error.details.errors).toEqual([
      'Row 3: unknown layer "ABC"',
      'EMB: the plan adds up to 30.000 km, more than the package length (20 km)',
    ]);
  });

  it('planned against actual, and days behind per layer', async () => {
    const ok = await as('pm').post('/api/packages/1/plan', {
      csv: 'month,layer,planned_km\n2026-10,EMB,2\n2026-11,EMB,2\n2026-12,EMB,2\n2026-10,SG,1\n2026-11,SG,1.5\n2026-12,SG,2',
      fileName: 'plan.csv',
    });
    expect(ok.status).toBe(200);
    const pva = (await as('pm').get('/api/packages/1/planned-vs-actual')).body;
    const emb = pva.layers.find((l: any) => l.code === 'EMB');
    // Plan expects 4.13 km on 2 Dec; actual 3 km, which the plan reached on 16 Nov
    expect(emb.actualKm).toBe(3);
    expect(emb.schedule.status).toBe('BEHIND');
    expect(emb.schedule.days).toBe(16);
    expect(pva.dates.length).toBe(emb.planned.length);
    expect(emb.actual.filter((x: any) => x === null).length).toBeGreaterThan(0); // no "actual" in the future
  });

  it('stuck stretches and RFIs waiting more than 48 hours', async () => {
    clock.setNow(new Date('2026-12-05T10:00:00+05:30'));
    const s = (await as('pm').get('/api/packages/1/stuck')).body;
    // EMB 0-2 km approved 1 Oct; SG started on 0-1.5 km -> EMB 1+500 to 2+000 stuck. EMB 2-3 km approved 25 Nov: not yet 30 days.
    expect(s.stuck.map((x: any) => [x.layer, x.label, x.nextLayer])).toEqual([
      ['EMB', '1+500 to 2+000', 'SG'],
      ['SG', '0+000 to 1+000', 'GSB'],
    ]);
    expect(s.waiting.map((r: any) => r.layerCode)).toEqual(['SG']);
    expect(s.waiting[0].hoursWaiting).toBeGreaterThan(48);
    clock.setNow(new Date('2026-12-02T10:00:00+05:30'));
  });

  it('weekly PDF report', async () => {
    const r = await as('pm').get('/api/packages/1/report.pdf');
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toBe('application/pdf');
    expect(r.body.subarray(0, 4).toString()).toBe('%PDF');
  });

  it('overview for the landing dashboard', async () => {
    const o = (await as('pm').get('/api/overview')).body;
    expect(o.map((p: any) => p.code)).toEqual(['PKG1', 'PKG2']);
    expect(o[0].openRfis).toBe(1);
  });
});
