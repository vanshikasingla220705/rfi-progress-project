/**
 * Progress is worked out ONLY from approved stretches.
 *
 * approved[k] = union of active approved stretches of layer k (overlaps counted once)
 * sound[k]    = approved[k] ∩ sound[k-1]   (sound[bottom] = approved[bottom])
 * atRisk[k]   = approved[k] − sound[k]
 * km done[k]  = length(sound[k])
 *
 * Normally approved[k] ⊆ sound[k-1] because the layer rule is enforced when an
 * RFI is raised and when it is approved. The two only differ after an approval
 * lower down is revoked (Variant B): everything built on top of the revoked
 * stretch becomes "at risk" and drops out of progress, at every layer above.
 */
import { Interval, intersect, subtract, totalLength, union } from './intervals';
import { LayerRec } from './rules';
import { RfiStatus, UNDER_INSPECTION } from './stateMachine';

export interface StretchHistoryRec extends Interval {
  layerId: number;
  approvedAt: Date;
  revokedAt: Date | null;
}

export interface LayerCoverage {
  approved: Interval[];
  sound: Interval[];
  atRisk: Interval[];
}

export function isActive(s: { approvedAt: Date; revokedAt: Date | null }, asOf: Date): boolean {
  return s.approvedAt <= asOf && (s.revokedAt === null || s.revokedAt > asOf);
}

export function coverageByLayer(
  layers: LayerRec[],
  stretches: StretchHistoryRec[],
  asOf: Date,
): Map<number, LayerCoverage> {
  const out = new Map<number, LayerCoverage>();
  const ordered = [...layers].sort((a, b) => a.seq - b.seq);
  let below: Interval[] | null = null;
  for (const layer of ordered) {
    const approved = union(stretches.filter((s) => s.layerId === layer.id && isActive(s, asOf)));
    const sound: Interval[] = below === null ? approved : intersect(approved, below);
    out.set(layer.id, { approved, sound, atRisk: subtract(approved, sound) });
    below = sound;
  }
  return out;
}

export interface LayerProgress {
  layerId: number;
  code: string;
  doneM: number;
  atRiskM: number;
  totalM: number;
  percent: number;
}

export function progressByLayer(
  layers: LayerRec[],
  stretches: StretchHistoryRec[],
  asOf: Date,
  packageLengthM: number,
): LayerProgress[] {
  const cov = coverageByLayer(layers, stretches, asOf);
  return [...layers]
    .sort((a, b) => a.seq - b.seq)
    .map((l) => {
      const c = cov.get(l.id)!;
      const doneM = totalLength(c.sound);
      return {
        layerId: l.id,
        code: l.code,
        doneM,
        atRiskM: totalLength(c.atRisk),
        totalM: packageLengthM,
        percent: packageLengthM ? Math.round((doneM / packageLengthM) * 1000) / 10 : 0,
      };
    });
}

export type StripStatus = 'APPROVED' | 'AT_RISK' | 'UNDER_INSPECTION' | 'REJECTED' | 'NOT_STARTED';

export interface StripRfiRec extends Interval {
  layerId: number;
  status: RfiStatus;
  isCorrection: boolean; // a Draft created from the rejected part of a partial approval
}

export interface StripSegment extends Interval {
  status: StripStatus;
}

/**
 * Colour every metre of every layer with one status. Priority, highest first:
 * approved > at risk > under inspection > rejected (incl. revoked) > not started.
 */
export function stripSegments(args: {
  layers: LayerRec[];
  coverage: Map<number, LayerCoverage>;
  rfis: StripRfiRec[];
  revoked: (Interval & { layerId: number })[];
  packageLengthM: number;
}): Map<number, StripSegment[]> {
  const { layers, coverage, rfis, revoked, packageLengthM } = args;
  const out = new Map<number, StripSegment[]>();
  for (const layer of layers) {
    const cov = coverage.get(layer.id)!;
    const mine = rfis.filter((r) => r.layerId === layer.id);
    const approved = cov.sound;
    const atRisk = subtract(cov.atRisk, approved);
    const taken = union([...approved, ...atRisk]);
    const under = subtract(
      mine.filter((r) => UNDER_INSPECTION.includes(r.status)),
      taken,
    );
    const taken2 = union([...taken, ...under]);
    const rejected = subtract(
      [
        ...mine.filter((r) => r.status === 'REJECTED' || (r.status === 'DRAFT' && r.isCorrection)),
        ...revoked.filter((r) => r.layerId === layer.id),
      ],
      taken2,
    );
    const taken3 = union([...taken2, ...rejected]);
    const notStarted = subtract([{ from: 0, to: packageLengthM }], taken3);
    const segs: StripSegment[] = [
      ...approved.map((i) => ({ ...i, status: 'APPROVED' as const })),
      ...atRisk.map((i) => ({ ...i, status: 'AT_RISK' as const })),
      ...under.map((i) => ({ ...i, status: 'UNDER_INSPECTION' as const })),
      ...rejected.map((i) => ({ ...i, status: 'REJECTED' as const })),
      ...notStarted.map((i) => ({ ...i, status: 'NOT_STARTED' as const })),
    ].sort((a, b) => a.from - b.from);
    out.set(layer.id, segs);
  }
  return out;
}

/**
 * Stuck stretches: layer k approved more than `days` ago, but layer k+1 has not
 * started there (no non-draft RFI and no approval of layer k+1 covers it).
 */
export function stuckStretches(args: {
  layers: LayerRec[];
  stretches: (StretchHistoryRec & { rfiNumber?: string })[];
  startedByLayer: Map<number, Interval[]>;
  now: Date;
  days: number;
}): { layerId: number; nextLayerId: number; from: number; to: number; approvedAt: Date; idleDays: number }[] {
  const { layers, stretches, startedByLayer, now, days } = args;
  const ordered = [...layers].sort((a, b) => a.seq - b.seq);
  const cutoff = now.getTime() - days * 86400_000;
  const out: { layerId: number; nextLayerId: number; from: number; to: number; approvedAt: Date; idleDays: number }[] =
    [];
  for (let k = 0; k < ordered.length - 1; k++) {
    const layer = ordered[k];
    const next = ordered[k + 1];
    const started = startedByLayer.get(next.id) ?? [];
    for (const s of stretches) {
      if (s.layerId !== layer.id || !isActive(s, now) || s.approvedAt.getTime() > cutoff) continue;
      for (const piece of subtract([s], started)) {
        out.push({
          layerId: layer.id,
          nextLayerId: next.id,
          from: piece.from,
          to: piece.to,
          approvedAt: s.approvedAt,
          idleDays: Math.floor((now.getTime() - s.approvedAt.getTime()) / 86400_000),
        });
      }
    }
  }
  return out.sort((a, b) => b.idleDays - a.idleDays || a.from - b.from);
}
