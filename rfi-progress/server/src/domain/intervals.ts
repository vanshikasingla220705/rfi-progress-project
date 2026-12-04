/**
 * Interval maths along the road.
 *
 * Every stretch is a half-open interval [from, to) of integer metres measured as
 * a *position* along the actual road (see chainage.ts for how chainage labels map
 * to positions). Half-open intervals make adjacency exact: [0,500) and [500,700)
 * touch without overlapping, and their union is [0,700).
 */
export interface Interval {
  from: number;
  to: number;
}

export function isValid(i: Interval): boolean {
  return Number.isInteger(i.from) && Number.isInteger(i.to) && i.to > i.from;
}

export function length(i: Interval): number {
  return Math.max(0, i.to - i.from);
}

/** Sort and merge overlapping or touching intervals. Overlaps are counted once. */
export function union(intervals: Interval[]): Interval[] {
  const sorted = intervals
    .filter((i) => i.to > i.from)
    .map((i) => ({ from: i.from, to: i.to }))
    .sort((a, b) => a.from - b.from || a.to - b.to);
  const out: Interval[] = [];
  for (const cur of sorted) {
    const last = out[out.length - 1];
    if (last && cur.from <= last.to) {
      last.to = Math.max(last.to, cur.to);
    } else {
      out.push(cur);
    }
  }
  return out;
}

/** Total length of a set of intervals, counting overlaps once. */
export function totalLength(intervals: Interval[]): number {
  return union(intervals).reduce((sum, i) => sum + length(i), 0);
}

/** Parts of `a` not covered by any interval in `b`. */
export function subtract(a: Interval[], b: Interval[]): Interval[] {
  const minus = union(b);
  const result: Interval[] = [];
  for (const piece of union(a)) {
    let cursor = piece.from;
    for (const m of minus) {
      if (m.to <= cursor) continue;
      if (m.from >= piece.to) break;
      if (m.from > cursor) result.push({ from: cursor, to: Math.min(m.from, piece.to) });
      cursor = Math.max(cursor, m.to);
      if (cursor >= piece.to) break;
    }
    if (cursor < piece.to) result.push({ from: cursor, to: piece.to });
  }
  return result;
}

/** Parts covered by both `a` and `b`. */
export function intersect(a: Interval[], b: Interval[]): Interval[] {
  const ua = union(a);
  const ub = union(b);
  const out: Interval[] = [];
  let i = 0;
  let j = 0;
  while (i < ua.length && j < ub.length) {
    const from = Math.max(ua[i].from, ub[j].from);
    const to = Math.min(ua[i].to, ub[j].to);
    if (to > from) out.push({ from, to });
    if (ua[i].to < ub[j].to) i++;
    else j++;
  }
  return out;
}

export function overlaps(a: Interval, b: Interval): boolean {
  return a.from < b.to && b.from < a.to;
}

/** True when `inner` lies completely inside the union of `outer`. */
export function covers(outer: Interval[], inner: Interval): boolean {
  return subtract([inner], outer).length === 0;
}

/**
 * The uncovered gap that contains `point`, bounded by covered stretches or by
 * the package limits. Returns null when `point` itself is covered.
 */
export function gapAround(covered: Interval[], point: number, limits: Interval): Interval | null {
  const u = union(covered);
  if (u.some((c) => c.from <= point && point < c.to)) return null;
  let from = limits.from;
  let to = limits.to;
  for (const c of u) {
    if (c.to <= point) from = Math.max(from, c.to);
    if (c.from > point) {
      to = Math.min(to, c.from);
      break;
    }
  }
  return { from, to };
}
