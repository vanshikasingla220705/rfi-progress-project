/**
 * Business rules for raising (and approving) an RFI on a chainage range.
 * Pure functions: they take plain data and return a list of violations, so they
 * are easy to unit-test and the UI can show every problem at once.
 */
import { Alignment, packageLength, rangeLabel } from './chainage';
import { Interval, intersect, length, subtract, union, gapAround } from './intervals';
import { STATUS_LABEL, RfiStatus } from './stateMachine';

export interface LayerRec {
  id: number;
  code: string; // EMB, SG, GSB, WMM, DBM, BC
  name: string;
  seq: number; // 1 = bottom
  curingHours: number; // Variant A: wait after approval of THIS layer before the next layer may be requested
}

export interface StretchRec extends Interval {
  layerId: number;
  approvedAt: Date;
  rfiNumber?: string;
}

export interface OpenRfiRec extends Interval {
  id: number;
  number: string;
  status: RfiStatus;
}

export interface Violation {
  code: 'BAD_RANGE' | 'LAYER_BELOW_NOT_APPROVED' | 'CURING' | 'OVERLAP' | 'MIN_LENGTH';
  message: string;
  stretches?: { from: number; to: number; label: string }[];
}

const km = (m: number) => `${Math.round(m)} m`;

export function checkRange(range: Interval, a: Alignment): Violation[] {
  const total = packageLength(a);
  if (!Number.isInteger(range.from) || !Number.isInteger(range.to)) {
    return [{ code: 'BAD_RANGE', message: 'Chainage must be in whole metres' }];
  }
  if (range.to <= range.from) {
    return [{ code: 'BAD_RANGE', message: 'The "to" chainage must be after the "from" chainage' }];
  }
  if (range.from < 0 || range.to > total) {
    return [{ code: 'BAD_RANGE', message: `The range must lie inside the package (${rangeLabel(0, total, a)})` }];
  }
  return [];
}

/**
 * Layer rule along the chainage: the layer below must be approved (and not at
 * risk) over the whole range. `lowerSound` is the sound coverage of the layer
 * below (see progress.ts). Also checks curing time (Variant A).
 */
export function checkLayerBelow(args: {
  range: Interval;
  lower: LayerRec | null;
  lowerSound: Interval[];
  lowerStretches: StretchRec[]; // active approvals of the lower layer, with dates
  now: Date;
  alignment: Alignment;
}): Violation[] {
  const { range, lower, lowerSound, lowerStretches, now, alignment } = args;
  if (!lower) return []; // the bottom layer has nothing below it
  const out: Violation[] = [];
  const missing = subtract([range], lowerSound);
  if (missing.length) {
    const labels = missing.map((m) => rangeLabel(m.from, m.to, alignment));
    out.push({
      code: 'LAYER_BELOW_NOT_APPROVED',
      message: `${lower.code} not approved on ${labels.join(', ')}`,
      stretches: missing.map((m, i) => ({ ...m, label: labels[i] })),
    });
  }
  if (lower.curingHours > 0) {
    const ms = lower.curingHours * 3600_000;
    const covered = intersect([range], lowerSound);
    const curing: (Interval & { readyAt: Date })[] = [];
    for (const s of lowerStretches) {
      const readyAt = new Date(s.approvedAt.getTime() + ms);
      if (readyAt <= now) continue;
      for (const piece of intersect(covered, [s])) curing.push({ ...piece, readyAt });
    }
    // A piece is only blocked if no *cured* approval also covers it.
    const cured = lowerStretches.filter((s) => s.approvedAt.getTime() + ms <= now.getTime());
    const blocked = subtract(union(curing), cured);
    if (blocked.length) {
      const readyAt = new Date(Math.max(...curing.map((c) => c.readyAt.getTime())));
      const labels = blocked.map((b) => rangeLabel(b.from, b.to, alignment));
      out.push({
        code: 'CURING',
        message: `${lower.code} is still curing on ${labels.join(', ')} (needs ${lower.curingHours} h after approval; ready at ${formatIst(readyAt)})`,
        stretches: blocked.map((b, i) => ({ ...b, label: labels[i] })),
      });
    }
  }
  return out;
}

/** Two open or approved RFIs for the same layer may not overlap. */
export function checkOverlap(args: {
  range: Interval;
  layer: LayerRec;
  sameLayerApproved: StretchRec[];
  sameLayerOpen: OpenRfiRec[];
  alignment: Alignment;
}): Violation[] {
  const { range, layer, sameLayerApproved, sameLayerOpen, alignment } = args;
  const out: Violation[] = [];
  const approvedHits = intersect([range], sameLayerApproved);
  if (approvedHits.length) {
    const labels = approvedHits.map((h) => rangeLabel(h.from, h.to, alignment));
    out.push({
      code: 'OVERLAP',
      message: `${layer.code} is already approved on ${labels.join(', ')}`,
      stretches: approvedHits.map((h, i) => ({ ...h, label: labels[i] })),
    });
  }
  for (const r of sameLayerOpen) {
    const hit = intersect([range], [r]);
    if (hit.length) {
      const label = rangeLabel(hit[0].from, hit[0].to, alignment);
      out.push({
        code: 'OVERLAP',
        message: `${layer.code} on ${label} is already covered by ${r.number} (${STATUS_LABEL[r.status]})`,
        stretches: [{ ...hit[0], label }],
      });
    }
  }
  return out;
}

/**
 * Variant D. An RFI must cover at least `minLength` metres, except when it
 * exactly fills a gap shorter than `minLength` between approved stretches of
 * the same layer (the package ends count as boundaries). Revisions created by a
 * rejection or a partial approval keep the range they were given, so they are
 * exempt.
 */
export function checkMinLength(args: {
  range: Interval;
  layer: LayerRec;
  minLength: number;
  isRevision: boolean;
  sameLayerApproved: Interval[];
  alignment: Alignment;
}): Violation[] {
  const { range, layer, minLength, isRevision, sameLayerApproved, alignment } = args;
  if (minLength <= 0 || isRevision || length(range) >= minLength) return [];
  const gap = gapAround(sameLayerApproved, range.from, { from: 0, to: packageLength(alignment) });
  const fillsShortGap = !!gap && gap.from === range.from && gap.to === range.to && length(gap) < minLength;
  if (fillsShortGap) return [];
  return [
    {
      code: 'MIN_LENGTH',
      message:
        `An RFI must cover at least ${km(minLength)} (this one is ${km(length(range))}). ` +
        `A shorter RFI is allowed only when it exactly fills a gap under ${km(minLength)} between approved ${layer.code} stretches.`,
    },
  ];
}

export function formatIst(d: Date): string {
  return d.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}
