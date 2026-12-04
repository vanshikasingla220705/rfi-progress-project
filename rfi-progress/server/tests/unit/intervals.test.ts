import { describe, expect, it } from 'vitest';
import { covers, gapAround, intersect, subtract, totalLength, union } from '../../src/domain/intervals';

const I = (from: number, to: number) => ({ from, to });

describe('union', () => {
  it('merges overlapping and touching stretches', () => {
    expect(union([I(500, 700), I(0, 500), I(600, 900)])).toEqual([I(0, 900)]);
  });
  it('keeps gaps', () => {
    expect(union([I(10000, 10500), I(10700, 11000)])).toEqual([I(10000, 10500), I(10700, 11000)]);
  });
  it('drops empty or inverted intervals', () => {
    expect(union([I(5, 5), I(9, 3), I(1, 2)])).toEqual([I(1, 2)]);
  });
});

describe('totalLength counts overlaps once', () => {
  it('two overlapping approvals of 500 m that share 200 m make 800 m', () => {
    expect(totalLength([I(0, 500), I(300, 800)])).toBe(800);
  });
  it('identical stretches count once', () => {
    expect(totalLength([I(0, 300), I(0, 300), I(0, 300)])).toBe(300);
  });
  it('separate stretches add up', () => {
    expect(totalLength([I(10000, 10500), I(10700, 11000)])).toBe(800);
  });
});

describe('subtract finds gaps', () => {
  it('names the missing stretch between two approvals (panel scenario)', () => {
    expect(subtract([I(10000, 11000)], [I(10000, 10500), I(10700, 11000)])).toEqual([I(10500, 10700)]);
  });
  it('finds gaps at both ends and in the middle', () => {
    expect(subtract([I(0, 1000)], [I(100, 200), I(400, 900)])).toEqual([I(0, 100), I(200, 400), I(900, 1000)]);
  });
  it('returns nothing when fully covered, even by overlapping pieces', () => {
    expect(subtract([I(0, 1000)], [I(0, 600), I(500, 1000)])).toEqual([]);
  });
  it('returns the whole range when nothing covers it', () => {
    expect(subtract([I(0, 100)], [])).toEqual([I(0, 100)]);
  });
});

describe('intersect', () => {
  it('returns the common parts', () => {
    expect(intersect([I(0, 1000)], [I(-50, 100), I(900, 2000)])).toEqual([I(0, 100), I(900, 1000)]);
  });
  it('touching stretches do not overlap', () => {
    expect(intersect([I(0, 500)], [I(500, 700)])).toEqual([]);
  });
});

describe('covers and gapAround', () => {
  it('covers checks a range against a set', () => {
    expect(covers([I(0, 500), I(500, 900)], I(100, 800))).toBe(true);
    expect(covers([I(0, 500), I(510, 900)], I(100, 800))).toBe(false);
  });
  it('finds the gap containing a point, bounded by stretches or limits', () => {
    expect(gapAround([I(0, 500), I(560, 900)], 520, I(0, 20000))).toEqual(I(500, 560));
    expect(gapAround([I(100, 500)], 20, I(0, 20000))).toEqual(I(0, 100));
    expect(gapAround([I(100, 500)], 200, I(0, 20000))).toBeNull();
  });
});
