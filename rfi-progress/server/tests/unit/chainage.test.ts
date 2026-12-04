import { describe, expect, it } from 'vitest';
import { formatLabel, packageLength, parseLabel, rangeLabel, toLabel, toPosition } from '../../src/domain/chainage';

const straight = { startM: 0, endM: 20000, equations: [] };
// Variant C: at 14+600 the chainage jumps back to 14+450
const realigned = { startM: 0, endM: 20000, equations: [{ backM: 14600, aheadM: 14450 }] };

describe('chainage text', () => {
  it('parses km+m', () => {
    expect(parseLabel('12+300').m).toBe(12300);
    expect(parseLabel(' 0+050 ').m).toBe(50);
    expect(parseLabel("14+500'").occurrence).toBe(1);
  });
  it('formats with three-digit metres', () => {
    expect(formatLabel(12300)).toBe('12+300');
    expect(formatLabel(50)).toBe('0+050');
    expect(formatLabel(20000)).toBe('20+000');
  });
  it('rejects bad text with a readable message', () => {
    expect(() => parseLabel('12.3')).toThrow(/not a chainage/);
    expect(() => parseLabel('12+50')).toThrow(/three digits/);
    expect(() => parseLabel('')).toThrow();
  });
  it('rejects chainage outside the package', () => {
    expect(() => toPosition('20+100', straight)).toThrow(/does not exist in this package/);
  });
});

describe('straight package: label = position', () => {
  it('maps both ways', () => {
    expect(toPosition('10+500', straight)).toBe(10500);
    expect(toLabel(10500, straight)).toBe('10+500');
    expect(packageLength(straight)).toBe(20000);
  });
});

describe('Variant C realignment (14+600 jumps back to 14+450)', () => {
  it('makes the package 150 m longer than its chainage says', () => {
    expect(packageLength(realigned)).toBe(20150);
  });
  it('labels before the jump are unchanged', () => {
    expect(toPosition('14+500', realigned)).toBe(14500);
    expect(toPosition('14+600', realigned)).toBe(14600);
  });
  it('the repeated stretch is written with a prime', () => {
    expect(toPosition("14+500'", realigned)).toBe(14650);
    expect(toPosition("14+600'", realigned)).toBe(14750);
    expect(toLabel(14650, realigned)).toBe("14+500'");
  });
  it('the jump point has two names but one position', () => {
    expect(toPosition("14+450'", realigned)).toBe(14600);
    expect(toLabel(14600, realigned)).toBe('14+600');
  });
  it('labels after the repeated stretch need no prime and are shifted by 150 m', () => {
    expect(toPosition('15+000', realigned)).toBe(15150);
    expect(toLabel(15150, realigned)).toBe('15+000');
    expect(toPosition('20+000', realigned)).toBe(20150);
  });
  it('a range across the jump has its true length', () => {
    const from = toPosition('14+400', realigned);
    const to = toPosition('14+700', realigned);
    expect(to - from).toBe(450); // 200 m to the jump + 250 m after it, not 300 m
    expect(rangeLabel(from, to, realigned)).toBe('14+400 to 14+700');
  });
  it('rejects a third occurrence', () => {
    expect(() => toPosition("14+500''", realigned)).toThrow(/appears 2 time/);
  });
  it('round-trips every 10 m', () => {
    for (let p = 0; p <= 20150; p += 10) expect(toPosition(toLabel(p, realigned), realigned)).toBe(p);
  });
  it('a forward jump makes the skipped labels invalid', () => {
    const gap = { startM: 0, endM: 20000, equations: [{ backM: 5000, aheadM: 5200 }] };
    expect(() => toPosition('5+100', gap)).toThrow(/does not exist/);
    expect(toPosition('5+200', gap)).toBe(5000);
    expect(packageLength(gap)).toBe(19800);
  });
});
