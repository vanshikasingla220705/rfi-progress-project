import { FormEvent, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../auth';
import { StripData } from '../components/StripView';
import { ErrorMsg } from '../components/ui';
import { STRIP_LABEL, metres } from '../format';
import { useLoad } from '../hooks';

/** The layer below and the requested layer around the chosen range, so the contractor sees why. */
function RangePreview({ strip, layerCode, range }: { strip: StripData; layerCode: string; range: { from: number; to: number } | null }) {
  const idx = strip.layers.findIndex((l) => l.code === layerCode);
  if (idx < 0 || !range) return null;
  const shown = strip.layers.slice(Math.max(0, idx - 1), idx + 1).reverse();
  const pad = Math.max(200, (range.to - range.from) * 0.4);
  const from = Math.max(0, range.from - pad);
  const to = Math.min(strip.package.lengthM, range.to + pad);
  const pct = (p: number) => ((Math.min(Math.max(p, from), to) - from) / (to - from)) * 100;
  return (
    <div className="stack" style={{ marginTop: 6 }}>
      {shown.map((l) => (
        <div key={l.id} className="strip-row" style={{ gridTemplateColumns: '48px 1fr' }}>
          <div className="strip-code">{l.code}</div>
          <div className="strip-track" style={{ height: 22 }}>
            {l.segments
              .filter((s) => s.to > from && s.from < to && s.status !== 'NOT_STARTED')
              .map((s) => (
                <div
                  key={s.from}
                  className={`strip-seg s-${s.status}`}
                  title={`${STRIP_LABEL[s.status]} ${s.label}`}
                  style={{ left: `${pct(s.from)}%`, width: `${pct(s.to) - pct(s.from)}%`, cursor: 'default' }}
                />
              ))}
            <div
              style={{
                position: 'absolute',
                top: 0,
                bottom: 0,
                left: `${pct(range.from)}%`,
                width: `${pct(range.to) - pct(range.from)}%`,
                outline: '3px solid var(--marking)',
                outlineOffset: -3,
                zIndex: 3,
              }}
            />
          </div>
        </div>
      ))}
      <div className="small muted">Yellow outline: the range you are requesting.</div>
    </div>
  );
}

export default function RfiNew() {
  const { user } = useAuth();
  const nav = useNavigate();
  const pkgs = useLoad<any[]>('/packages');
  const layers = useLoad<any[]>('/layers');
  const [f, setF] = useState({ packageId: '', layer: 'EMB', from: '', to: '', description: '' });
  const [check, setCheck] = useState<any>(null);
  const [checkErr, setCheckErr] = useState<unknown>(null);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const strip = useLoad<StripData>(f.packageId ? `/packages/${f.packageId}/strip` : null);

  useEffect(() => {
    if (!f.packageId && pkgs.data?.length) setF((x) => ({ ...x, packageId: String(pkgs.data![0].id) }));
  }, [pkgs.data, f.packageId]);

  // Live check of every rule as the contractor types (debounced).
  useEffect(() => {
    setCheck(null);
    setCheckErr(null);
    if (!f.packageId || !/^\d+\+\d{3}'*$/.test(f.from.trim()) || !/^\d+\+\d{3}'*$/.test(f.to.trim())) return;
    const t = setTimeout(async () => {
      try {
        setCheck(await api.post('/rfis/validate', { packageId: Number(f.packageId), layer: f.layer, from: f.from, to: f.to }));
      } catch (e) {
        setCheckErr(e);
      }
    }, 300);
    return () => clearTimeout(t);
  }, [f.packageId, f.layer, f.from, f.to]);

  const range = useMemo(() => (check ? check.range : null), [check]);

  const save = async (e: FormEvent | null, submit: boolean) => {
    e?.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post('/rfis', { ...f, packageId: Number(f.packageId), submit });
      nav(`/rfis/${r.id}`, { state: { flash: submit ? `${r.number} submitted. The engineer has been asked to inspect it.` : `${r.number} saved as a draft.` } });
    } catch (e2) {
      setErr(e2);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Raise an RFI</h1>
          <div className="sub">Ask the engineer to inspect a finished layer on a stretch of road, before the next layer starts.</div>
        </div>
      </div>
      <div className="split">
        <form className="panel stack" onSubmit={(e) => save(e, true)}>
          <ErrorMsg error={err} />
          <div className="form-grid">
            <label className="field">
              <span>Package</span>
              <select value={f.packageId} onChange={(e) => setF({ ...f, packageId: e.target.value })} required>
                {(pkgs.data ?? []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} {p.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Layer</span>
              <select value={f.layer} onChange={(e) => setF({ ...f, layer: e.target.value })}>
                {(layers.data ?? []).map((l) => (
                  <option key={l.id} value={l.code}>
                    {l.code} {l.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>From chainage</span>
              <input className="chainage" placeholder="10+000" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} required />
            </label>
            <label className="field">
              <span>To chainage</span>
              <input className="chainage" placeholder="10+500" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} required />
            </label>
          </div>
          <p className="small muted" style={{ margin: 0 }}>
            Write chainage as km+metres, for example 12+300. Where a realignment repeats a chainage, add a prime for the second occurrence: 14+500'.
          </p>
          <label className="field">
            <span>Work done</span>
            <textarea value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="GSB laid 200 mm thick in two layers; gradation test passed" />
          </label>
          <div className="row">
            <button className="btn btn-primary" disabled={busy || (check && !check.ok)}>
              Submit for inspection
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => save(null, false)}>
              Save as draft
            </button>
          </div>
        </form>
        <aside className="panel">
          <h2 style={{ marginBottom: 8 }}>Check before you submit</h2>
          {!check && !checkErr && <p className="small muted">Enter the chainage range to check it against the layer below, other RFIs and the minimum length.</p>}
          <ErrorMsg error={checkErr} />
          {check && check.ok && (
            <div className="msg msg-ok">
              <p>
                Ready to submit: {f.layer} on {f.from} to {f.to}, {metres(check.lengthM)}.
              </p>
            </div>
          )}
          {check && !check.ok && (
            <div className="msg msg-error">
              <p>This RFI would be refused:</p>
              <ul>
                {check.violations.map((v: any, i: number) => (
                  <li key={i}>{v.message}</li>
                ))}
              </ul>
            </div>
          )}
          {strip.data && <RangePreview strip={strip.data} layerCode={f.layer} range={range} />}
          {user && <p className="small muted" style={{ marginTop: 12 }}>The server checks all of this again when you submit.</p>}
        </aside>
      </div>
    </div>
  );
}
