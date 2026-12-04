/**
 * Chainage <-> position.
 *
 * A chainage *label* such as 12+300 is what engineers write on the drawings.
 * A *position* is the real distance in metres from the start of the package.
 * Without realignment they are the same number. A chainage equation
 * ("at 14+600 the chainage jumps back to 14+450", Variant C) breaks that:
 * the labels 14+450 .. 14+600 then appear twice on the ground.
 *
 * All storage, overlap and length maths use positions, so lengths stay correct.
 * Labels are only used at the edges (input and display).
 *
 * The second occurrence of a repeated label is written with a prime: 14+500'
 * (a third would be 14+500''). The point where the jump happens has two names,
 * 14+600 (back) = 14+450' (ahead); it is displayed with the back label.
 */
import { AppError } from '../errors';

export interface ChainageEquation {
  /** Label where the old alignment ends, e.g. 14600 for 14+600. */
  backM: number;
  /** Label the new alignment continues from at the same point, e.g. 14450. */
  aheadM: number;
}

export interface Alignment {
  startM: number; // label at the start of the package, usually 0
  endM: number; // label at the end, e.g. 20000
  equations: ChainageEquation[]; // in order along the road
}

interface Segment {
  labelFrom: number;
  labelTo: number;
  posFrom: number;
}

export function segments(a: Alignment): Segment[] {
  const segs: Segment[] = [];
  let labelFrom = a.startM;
  let posFrom = 0;
  for (const eq of a.equations) {
    if (eq.backM <= labelFrom) {
      throw new AppError(400, 'BAD_ALIGNMENT', `Chainage equation at ${formatLabel(eq.backM)} is out of order`);
    }
    segs.push({ labelFrom, labelTo: eq.backM, posFrom });
    posFrom += eq.backM - labelFrom;
    labelFrom = eq.aheadM;
  }
  if (a.endM <= labelFrom) {
    throw new AppError(400, 'BAD_ALIGNMENT', 'Package end chainage must be after the last equation');
  }
  segs.push({ labelFrom, labelTo: a.endM, posFrom });
  return segs;
}

/** Real length of the package in metres. */
export function packageLength(a: Alignment): number {
  const segs = segments(a);
  const last = segs[segs.length - 1];
  return last.posFrom + (last.labelTo - last.labelFrom);
}

export function formatLabel(m: number): string {
  const km = Math.floor(m / 1000);
  const rest = m - km * 1000;
  return `${km}+${String(rest).padStart(3, '0')}`;
}

const LABEL_RE = /^\s*(\d{1,4})\s*\+\s*(\d{1,3})\s*('*)\s*$/;

/** Parse "12+300" or "14+500'" into a label in metres and an occurrence index. */
export function parseLabel(text: string): { m: number; occurrence: number } {
  const match = LABEL_RE.exec(String(text ?? ''));
  if (!match) {
    throw new AppError(400, 'BAD_CHAINAGE', `"${text}" is not a chainage. Use km+m, for example 12+300`);
  }
  if (match[2].length !== 3) {
    throw new AppError(400, 'BAD_CHAINAGE', `"${text}": write metres with three digits, for example 12+050`);
  }
  return { m: Number(match[1]) * 1000 + Number(match[2]), occurrence: match[3].length };
}

/** Chainage text -> position (metres from the package start). */
export function toPosition(text: string, a: Alignment): number {
  const { m, occurrence } = parseLabel(text);
  const candidates = segments(a).filter((s) => m >= s.labelFrom && m <= s.labelTo);
  if (candidates.length === 0) {
    throw new AppError(
      400,
      'CHAINAGE_OUT_OF_PACKAGE',
      `Chainage ${formatLabel(m)} does not exist in this package (${formatLabel(a.startM)} to ${formatLabel(a.endM)})`,
    );
  }
  // A label that sits exactly on an equation point belongs to both sides; the
  // back side (no prime) and the ahead side (prime) are the same position, so
  // collapse candidates that resolve to the same place.
  const positions = [...new Set(candidates.map((s) => s.posFrom + (m - s.labelFrom)))];
  if (occurrence >= positions.length) {
    throw new AppError(
      400,
      'BAD_CHAINAGE',
      `Chainage ${formatLabel(m)}${"'".repeat(occurrence)} does not exist; ${formatLabel(m)} appears ${positions.length} time(s)`,
    );
  }
  return positions[occurrence];
}

/** Position -> chainage text, adding primes for repeated labels. */
export function toLabel(pos: number, a: Alignment): string {
  const segs = segments(a);
  const idx = segs.findIndex((s) => pos >= s.posFrom && pos <= s.posFrom + (s.labelTo - s.labelFrom));
  if (idx === -1) return `${formatLabel(pos)}?`;
  const seg = segs[idx];
  const m = seg.labelFrom + (pos - seg.posFrom);
  // Count earlier segments that also contain this label at a *different* position.
  const earlier = new Set(
    segs
      .slice(0, idx)
      .filter((s) => m >= s.labelFrom && m <= s.labelTo)
      .map((s) => s.posFrom + (m - s.labelFrom))
      .filter((p) => p !== pos),
  ).size;
  return formatLabel(m) + "'".repeat(earlier);
}

export function rangeLabel(from: number, to: number, a: Alignment): string {
  return `${toLabel(from, a)} to ${toLabel(to, a)}`;
}

/** True when the alignment has no equations, so label === position. */
export function isStraight(a: Alignment): boolean {
  return a.equations.length === 0 && a.startM === 0;
}
