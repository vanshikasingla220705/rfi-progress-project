import { describe, expect, it } from 'vitest';
import { checkLayerBelow, checkMinLength, checkOverlap, checkRange, LayerRec } from '../../src/domain/rules';

const A = { startM: 0, endM: 20000, equations: [] };
const GSB: LayerRec = { id: 3, code: 'GSB', name: 'GSB', seq: 3, curingHours: 0 };
const WMM: LayerRec = { id: 4, code: 'WMM', name: 'WMM', seq: 4, curingHours: 0 };
const now = new Date('2026-12-02T10:00:00+05:30');
const longAgo = new Date('2026-11-01T10:00:00+05:30');
const st = (layerId: number, from: number, to: number, approvedAt = longAgo) => ({ layerId, from, to, approvedAt });

describe('layer rule along the chainage', () => {
  const gsb = [st(3, 10000, 10500), st(3, 10700, 11000)];
  it('panel scenario: WMM 10+000 to 11+000 is refused, naming 10+500 to 10+700', () => {
    const v = checkLayerBelow({ range: { from: 10000, to: 11000 }, lower: GSB, lowerSound: gsb, lowerStretches: gsb, now, alignment: A });
    expect(v).toHaveLength(1);
    expect(v[0].code).toBe('LAYER_BELOW_NOT_APPROVED');
    expect(v[0].message).toBe('GSB not approved on 10+500 to 10+700');
  });
  it('panel scenario: WMM 10+000 to 10+500 is accepted', () => {
    expect(checkLayerBelow({ range: { from: 10000, to: 10500 }, lower: GSB, lowerSound: gsb, lowerStretches: gsb, now, alignment: A })).toEqual([]);
  });
  it('names every missing stretch, including the ends', () => {
    const v = checkLayerBelow({ range: { from: 9800, to: 11200 }, lower: GSB, lowerSound: gsb, lowerStretches: gsb, now, alignment: A });
    expect(v[0].message).toBe('GSB not approved on 9+800 to 10+000, 10+500 to 10+700, 11+000 to 11+200');
  });
  it('approval in several touching pieces covers the whole range', () => {
    const pieces = [st(3, 0, 300), st(3, 300, 700), st(3, 650, 1000)];
    expect(checkLayerBelow({ range: { from: 0, to: 1000 }, lower: GSB, lowerSound: pieces, lowerStretches: pieces, now, alignment: A })).toEqual([]);
  });
  it('the bottom layer needs nothing below it', () => {
    expect(checkLayerBelow({ range: { from: 0, to: 1000 }, lower: null, lowerSound: [], lowerStretches: [], now, alignment: A })).toEqual([]);
  });
});

describe('Variant A: curing time', () => {
  const curingGsb: LayerRec = { ...GSB, curingHours: 24 };
  it('refuses while the layer below is curing, and says when it will be ready', () => {
    const fresh = [st(3, 0, 500, new Date(now.getTime() - 10 * 3600_000))];
    const v = checkLayerBelow({ range: { from: 0, to: 500 }, lower: curingGsb, lowerSound: fresh, lowerStretches: fresh, now, alignment: A });
    expect(v[0].code).toBe('CURING');
    expect(v[0].message).toMatch(/GSB is still curing on 0\+000 to 0\+500 \(needs 24 h after approval; ready at 03 Dec 2026, 00:00\)/);
  });
  it('allows once the curing time has passed', () => {
    const old = [st(3, 0, 500, new Date(now.getTime() - 25 * 3600_000))];
    expect(checkLayerBelow({ range: { from: 0, to: 500 }, lower: curingGsb, lowerSound: old, lowerStretches: old, now, alignment: A })).toEqual([]);
  });
  it('only blocks the part that is still curing', () => {
    const mixed = [st(3, 0, 300, longAgo), st(3, 300, 500, new Date(now.getTime() - 3600_000))];
    const v = checkLayerBelow({ range: { from: 0, to: 500 }, lower: curingGsb, lowerSound: mixed, lowerStretches: mixed, now, alignment: A });
    expect(v[0].stretches?.map((s) => s.label)).toEqual(['0+300 to 0+500']);
  });
});

describe('no overlapping RFIs on the same layer', () => {
  it('refuses overlap with an approved stretch', () => {
    const v = checkOverlap({ range: { from: 400, to: 900 }, layer: WMM, sameLayerApproved: [st(4, 0, 500)], sameLayerOpen: [], alignment: A });
    expect(v[0].message).toBe('WMM is already approved on 0+400 to 0+500');
  });
  it('refuses overlap with an open RFI and names it', () => {
    const v = checkOverlap({
      range: { from: 400, to: 900 },
      layer: WMM,
      sameLayerApproved: [],
      sameLayerOpen: [{ id: 7, number: 'PKG1/WMM/0007', status: 'SCHEDULED', from: 800, to: 1200 }],
      alignment: A,
    });
    expect(v[0].message).toBe('WMM on 0+800 to 0+900 is already covered by PKG1/WMM/0007 (Scheduled)');
  });
  it('touching ranges are fine', () => {
    expect(checkOverlap({ range: { from: 500, to: 900 }, layer: WMM, sameLayerApproved: [st(4, 0, 500)], sameLayerOpen: [], alignment: A })).toEqual([]);
  });
});

describe('Variant D: minimum length', () => {
  const base = { layer: WMM, minLength: 100, isRevision: false, alignment: A };
  it('refuses a short RFI', () => {
    const v = checkMinLength({ ...base, range: { from: 0, to: 60 }, sameLayerApproved: [] });
    expect(v[0].message).toMatch(/at least 100 m \(this one is 60 m\)/);
  });
  it('allows a short RFI that exactly fills a short gap between approved stretches', () => {
    expect(checkMinLength({ ...base, range: { from: 500, to: 560 }, sameLayerApproved: [{ from: 0, to: 500 }, { from: 560, to: 900 }] })).toEqual([]);
  });
  it('allows filling a short gap at the package end', () => {
    expect(checkMinLength({ ...base, range: { from: 19950, to: 20000 }, sameLayerApproved: [{ from: 0, to: 19950 }] })).toEqual([]);
  });
  it('refuses a short RFI that only partly fills a short gap', () => {
    expect(checkMinLength({ ...base, range: { from: 500, to: 530 }, sameLayerApproved: [{ from: 0, to: 500 }, { from: 560, to: 900 }] })).toHaveLength(1);
  });
  it('refuses a short RFI in a long gap', () => {
    expect(checkMinLength({ ...base, range: { from: 500, to: 560 }, sameLayerApproved: [{ from: 0, to: 500 }, { from: 900, to: 1000 }] })).toHaveLength(1);
  });
  it('revisions keep their range, so they are exempt', () => {
    expect(checkMinLength({ ...base, isRevision: true, range: { from: 0, to: 60 }, sameLayerApproved: [] })).toEqual([]);
  });
  it('a minimum of 0 switches the rule off', () => {
    expect(checkMinLength({ ...base, minLength: 0, range: { from: 0, to: 10 }, sameLayerApproved: [] })).toEqual([]);
  });
  it('exactly 100 m is fine', () => {
    expect(checkMinLength({ ...base, range: { from: 0, to: 100 }, sameLayerApproved: [] })).toEqual([]);
  });
});

describe('range sanity', () => {
  it('to must be after from and inside the package', () => {
    expect(checkRange({ from: 500, to: 500 }, A)[0].message).toMatch(/after/);
    expect(checkRange({ from: 19900, to: 20100 }, A)[0].message).toMatch(/inside the package/);
    expect(checkRange({ from: 0, to: 100 }, A)).toEqual([]);
  });
});
