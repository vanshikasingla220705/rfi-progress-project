import { useMemo, useState } from 'react';
import { Segment, firstPosition, toLabel } from '../chainage';
import { STRIP_LABEL, km, metres } from '../format';

export interface StripSeg {
  from: number;
  to: number;
  status: string;
  label: string;
}
export interface StripLayer {
  id: number;
  code: string;
  name: string;
  doneM: number;
  atRiskM: number;
  segments: StripSeg[];
}
export interface StripData {
  package: {
    lengthM: number;
    segments: Segment[];
    equations: { pos: number; back: string; ahead: string }[];
  };
  layers: StripLayer[];
}

const LABEL_W = 108;
const KM_W = 92;

export const STRIP_ORDER = ['APPROVED', 'AT_RISK', 'UNDER_INSPECTION', 'REJECTED', 'NOT_STARTED'];

export function Legend() {
  return (
    <div className="legend" aria-label="Legend">
      {STRIP_ORDER.map((s) => (
        <span key={s}>
          <i className={`s-${s}`} />
          {STRIP_LABEL[s]}
        </span>
      ))}
    </div>
  );
}

function niceStep(spanM: number): number {
  const target = spanM / 8;
  for (const s of [10, 20, 50, 100, 200, 250, 500, 1000, 2000, 5000]) if (s >= target) return s;
  return 5000;
}

/**
 * The road in section: chainage across, layers down (BC on top, embankment at the
 * bottom, the way they are built). Every coloured block is a button.
 */
export function StripView({
  data,
  view,
  selected,
  onSelect,
}: {
  data: StripData;
  view: { from: number; to: number };
  selected?: { layerId: number; from: number; to: number } | null;
  onSelect: (layer: StripLayer, seg: StripSeg) => void;
}) {
  const [tip, setTip] = useState<{ x: number; y: number; text: string[] } | null>(null);
  const span = view.to - view.from;
  const pct = (p: number) => ((Math.min(Math.max(p, view.from), view.to) - view.from) / span) * 100;
  const layers = [...data.layers].reverse();
  const segs = data.package.segments;

  const ticks = useMemo(() => {
    // Ticks sit on round chainage labels (not round positions), so a realigned
    // package still ends at 20+000 on the ruler. Labels that fall too close to a
    // realignment point are skipped to keep the ruler readable.
    const step = niceStep(span);
    const out: { pos: number; label: string; minor: boolean }[] = [];
    const lo = Math.min(...segs.map((s) => s.labelFrom));
    const hi = Math.max(...segs.map((s) => s.labelTo));
    const eqs = data.package.equations.map((e) => e.pos);
    for (let m = Math.ceil(lo / step) * step; m <= hi; m += step) {
      const pos = firstPosition(m, segs);
      if (pos === null || pos < view.from || pos > view.to) continue;
      if (eqs.some((e) => Math.abs(e - pos) < span / 14)) continue;
      out.push({ pos, label: toLabel(pos, segs), minor: false });
    }
    return out.filter((_, i, arr) => arr.length <= 12 || i % 2 === 0);
  }, [view.from, view.to, span, segs, data.package.equations]);

  return (
    <div className="strip" onMouseLeave={() => setTip(null)} style={data.package.equations.length ? { marginTop: 26 } : undefined}>
      {layers.map((l) => (
        <div className="strip-row" key={l.id}>
          <div className="strip-code" title={l.name}>
            {l.code}
            <small>{l.name}</small>
          </div>
          <div className="strip-track" role="group" aria-label={`${l.name} along the chainage`}>
            {l.segments
              .filter((s) => s.to > view.from && s.from < view.to)
              .map((s) => {
                const isSel = selected && selected.layerId === l.id && selected.from === s.from && selected.to === s.to;
                return (
                  <button
                    key={`${s.from}-${s.status}`}
                    className={`strip-seg s-${s.status}${isSel ? ' selected' : ''}`}
                    style={{ left: `${pct(s.from)}%`, width: `${Math.max(pct(s.to) - pct(s.from), 0.15)}%` }}
                    aria-label={`${l.code} ${STRIP_LABEL[s.status]} ${s.label}`}
                    onClick={() => onSelect(l, s)}
                    onMouseMove={(e) =>
                      setTip({ x: e.clientX, y: e.clientY, text: [`${l.code}: ${STRIP_LABEL[s.status]}`, s.label, metres(s.to - s.from)] })
                    }
                    onFocus={(e) => {
                      const r = e.currentTarget.getBoundingClientRect();
                      setTip({ x: r.left + 8, y: r.top, text: [`${l.code}: ${STRIP_LABEL[s.status]}`, s.label, metres(s.to - s.from)] });
                    }}
                    onBlur={() => setTip(null)}
                  />
                );
              })}
          </div>
          <div className="strip-km">
            {km(l.doneM)} km
            {l.atRiskM > 0 && <span className="risk">{km(l.atRiskM)} km at risk</span>}
          </div>
        </div>
      ))}
      <div className="ruler">
        <div className="small muted">Chainage</div>
        <div className="ruler-track">
          {ticks.map((t) => (
            <span key={t.pos} className="tick" style={{ left: `${pct(t.pos)}%` }}>
              {t.label}
            </span>
          ))}
        </div>
        <div />
      </div>
      {data.package.equations
        .filter((e) => e.pos > view.from && e.pos < view.to)
        .map((e) => (
          <div
            key={e.pos}
            className="eq-line"
            title={`Realignment: ${e.back} = ${e.ahead}'`}
            style={{ left: `calc(${LABEL_W + 10}px + (100% - ${LABEL_W + KM_W + 20}px) * ${pct(e.pos) / 100})` }}
          >
            <span className="equation-label">
              Realignment: {e.back} = {e.ahead}'
            </span>
          </div>
        ))}
      {tip && (
        <div className="tooltip" style={{ left: tip.x + 14, top: tip.y + 14 }}>
          {tip.text.map((t, i) => (
            <div key={i} style={i === 0 ? { fontWeight: 700 } : undefined}>
              {t}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** A thin version for lists: just the bands, no interaction. */
export function MiniStrip({ data }: { data: StripData }) {
  const L = data.package.lengthM;
  return (
    <div className="mini-stack" aria-hidden="true">
      {[...data.layers].reverse().map((l) => (
        <div className="mini" key={l.id} title={l.code}>
          {l.segments
            .filter((s) => s.status !== 'NOT_STARTED')
            .map((s) => (
              <div key={s.from} className={`s-${s.status}`} style={{ left: `${(s.from / L) * 100}%`, width: `${((s.to - s.from) / L) * 100}%` }} />
            ))}
        </div>
      ))}
    </div>
  );
}
