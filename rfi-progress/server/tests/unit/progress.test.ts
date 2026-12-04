import { describe, expect, it } from 'vitest';
import { coverageByLayer, progressByLayer, stripSegments, stuckStretches } from '../../src/domain/progress';
import { LayerRec } from '../../src/domain/rules';

const L = (id: number, code: string): LayerRec => ({ id, code, name: code, seq: id, curingHours: 0 });
const layers = [L(1, 'EMB'), L(2, 'SG'), L(3, 'GSB'), L(4, 'WMM')];
const t = (d: string) => new Date(`${d}T10:00:00+05:30`);
const s = (layerId: number, from: number, to: number, approvedAt = t('2026-10-01'), revokedAt: Date | null = null) => ({
  layerId,
  from,
  to,
  approvedAt,
  revokedAt,
});
const now = t('2026-12-02');

describe('progress only from approvals', () => {
  it('km done is the total approved length, overlaps counted once', () => {
    const p = progressByLayer(layers, [s(1, 0, 600), s(1, 400, 1000), s(1, 2000, 2500)], now, 20000);
    expect(p[0].doneM).toBe(1500);
    expect(p[0].percent).toBe(7.5);
  });
  it('panel scenario: partial approval of WMM 10+000 to 10+300 gives 0.3 km', () => {
    const p = progressByLayer(
      layers,
      [s(1, 9000, 12000), s(2, 9000, 12000), s(3, 10000, 10500), s(3, 10700, 11000), s(4, 10000, 10300)],
      now,
      20000,
    );
    expect(p.find((x) => x.code === 'WMM')!.doneM).toBe(300);
    expect(p.find((x) => x.code === 'GSB')!.doneM).toBe(800);
  });
  it('as on a past date ignores later approvals and counts approvals revoked later', () => {
    const st = [s(1, 0, 500, t('2026-09-01')), s(1, 500, 900, t('2026-11-01')), s(1, 900, 1000, t('2026-09-01'), t('2026-10-15'))];
    expect(progressByLayer(layers, st, t('2026-10-01'), 20000)[0].doneM).toBe(600);
    expect(progressByLayer(layers, st, now, 20000)[0].doneM).toBe(900);
  });
});

describe('Variant B: revoked approval puts everything above at risk', () => {
  // GSB revoked on 200-400; WMM was approved over 0-1000 before that.
  const st = [
    s(1, 0, 1000),
    s(2, 0, 1000),
    s(3, 0, 200),
    s(3, 200, 400, t('2026-10-01'), t('2026-11-20')),
    s(3, 400, 1000),
    s(4, 0, 1000, t('2026-10-10')),
  ];
  it('the revoked layer loses the stretch and the layer above is at risk there', () => {
    const cov = coverageByLayer(layers, st, now);
    expect(cov.get(3)!.sound).toEqual([{ from: 0, to: 200 }, { from: 400, to: 1000 }]);
    expect(cov.get(4)!.atRisk).toEqual([{ from: 200, to: 400 }]);
    const p = progressByLayer(layers, st, now, 20000);
    expect(p.find((x) => x.code === 'GSB')!.doneM).toBe(800);
    expect(p.find((x) => x.code === 'WMM')!.doneM).toBe(800);
    expect(p.find((x) => x.code === 'WMM')!.atRiskM).toBe(200);
  });
  it('a revocation two layers down puts every layer above at risk', () => {
    const deep = [s(1, 0, 1000), s(2, 0, 1000, t('2026-10-01'), t('2026-11-20')), s(3, 0, 1000), s(4, 0, 1000)];
    const cov = coverageByLayer(layers, deep, now);
    expect(cov.get(3)!.atRisk).toEqual([{ from: 0, to: 1000 }]);
    expect(cov.get(4)!.atRisk).toEqual([{ from: 0, to: 1000 }]);
  });
  it('before the revocation date nothing was at risk', () => {
    const cov = coverageByLayer(layers, st, t('2026-11-01'));
    expect(cov.get(4)!.atRisk).toEqual([]);
  });
});

describe('strip view colours', () => {
  it('approved > at risk > under inspection > rejected > not started', () => {
    const st = [s(1, 0, 1000), s(2, 0, 500)];
    const cov = coverageByLayer(layers, st, now);
    const segs = stripSegments({
      layers,
      coverage: cov,
      rfis: [
        { layerId: 2, status: 'SUBMITTED', from: 500, to: 800, isCorrection: false },
        { layerId: 2, status: 'REJECTED', from: 400, to: 900, isCorrection: false },
        { layerId: 2, status: 'DRAFT', from: 900, to: 950, isCorrection: false },
      ],
      revoked: [],
      packageLengthM: 2000,
    });
    expect(segs.get(2)!.map((x) => [x.status, x.from, x.to])).toEqual([
      ['APPROVED', 0, 500],
      ['UNDER_INSPECTION', 500, 800],
      ['REJECTED', 800, 900],
      ['NOT_STARTED', 900, 2000],
    ]);
  });
});

describe('stuck stretches', () => {
  it('lists a layer approved over 30 days ago where the next layer has not started', () => {
    const st = [s(1, 0, 1000, t('2026-10-01')), s(1, 1000, 1500, t('2026-11-25'))];
    const out = stuckStretches({
      layers,
      stretches: st,
      startedByLayer: new Map([[2, [{ from: 0, to: 400 }]]]),
      now,
      days: 30,
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ layerId: 1, nextLayerId: 2, from: 400, to: 1000, idleDays: 62 });
  });
});
