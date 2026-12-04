/** Client copy of the position -> chainage label rule (server: domain/chainage.ts). */
export interface Segment {
  labelFrom: number;
  labelTo: number;
  posFrom: number;
}
const fmt = (m: number) => `${Math.floor(m / 1000)}+${String(Math.round(m) % 1000).padStart(3, '0')}`;

export function toLabel(pos: number, segs: Segment[]): string {
  const idx = segs.findIndex((s) => pos >= s.posFrom && pos <= s.posFrom + (s.labelTo - s.labelFrom));
  if (idx === -1) return fmt(pos);
  const seg = segs[idx];
  const m = seg.labelFrom + (pos - seg.posFrom);
  const earlier = new Set(
    segs
      .slice(0, idx)
      .filter((s) => m >= s.labelFrom && m <= s.labelTo)
      .map((s) => s.posFrom + (m - s.labelFrom))
      .filter((p) => p !== pos),
  ).size;
  return fmt(m) + "'".repeat(earlier);
}

/** First position that carries a given label (used for ruler ticks at round chainages). */
export function firstPosition(labelM: number, segs: Segment[]): number | null {
  const seg = segs.find((s) => labelM >= s.labelFrom && labelM <= s.labelTo);
  return seg ? seg.posFrom + (labelM - seg.labelFrom) : null;
}
