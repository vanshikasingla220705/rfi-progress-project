import { FormEvent, useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api } from '../api';
import { useAuth } from '../auth';
import { toLabel } from '../chainage';
import { exportStripPng } from '../components/exportPng';
import { RfiTable } from '../components/RfiTable';
import { Legend, StripData, StripLayer, StripSeg, StripView } from '../components/StripView';
import { ErrorMsg, Loading, Modal, Toast } from '../components/ui';
import { STRIP_LABEL, fmtDate, fmtDateTime, metres, scheduleText } from '../format';
import { useLoad } from '../hooks';

const TABS = [
  ['strip', 'Strip view'],
  ['progress', 'Planned against actual'],
  ['stuck', 'Stuck and waiting'],
  ['plan', 'Monthly plan'],
  ['revocations', 'Revoked approvals'],
] as const;

export default function PackagePage() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'strip';
  const pkgs = useLoad<any[]>('/packages');
  const pkg = pkgs.data?.find((p) => String(p.id) === id);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="crumb">
            <Link to="/">Overview</Link> / Package
          </div>
          <h1>
            {pkg?.code ?? 'Package'} <span style={{ fontWeight: 400 }}>{pkg?.name}</span>
          </h1>
          {pkg && (
            <div className="sub">
              {pkg.startLabel} to {pkg.endLabel}, {(pkg.lengthM / 1000).toFixed(3)} km of road
              {pkg.contractorName ? `. Contractor: ${pkg.contractorName}` : ''}
              {pkg.equations.length > 0 && `. Realignment: at ${pkg.equations[0].back} the chainage jumps to ${pkg.equations[0].ahead}`}
            </div>
          )}
        </div>
        <a className="btn" href={`/api/packages/${id}/report.pdf`}>
          Weekly report (PDF)
        </a>
      </div>
      <div className="tabs" role="tablist">
        {TABS.map(([k, label]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'active' : ''} onClick={() => setParams({ tab: k })}>
            {label}
          </button>
        ))}
      </div>
      {tab === 'strip' && <StripTab packageId={Number(id)} />}
      {tab === 'progress' && <ProgressTab packageId={Number(id)} />}
      {tab === 'stuck' && <StuckTab packageId={Number(id)} />}
      {tab === 'plan' && <PlanTab packageId={Number(id)} />}
      {tab === 'revocations' && <RevocationsTab packageId={Number(id)} />}
    </div>
  );
}

// ---------------------------------------------------------------------------

function StripTab({ packageId }: { packageId: number }) {
  const { user } = useAuth();
  const [asOf, setAsOf] = useState('');
  const strip = useLoad<StripData & { package: any; live: boolean; asOf: string }>(
    `/packages/${packageId}/strip${asOf ? `?asOf=${asOf}` : ''}`,
  );
  const [view, setView] = useState<{ from: number; to: number } | null>(null);
  const [sel, setSel] = useState<{ layer: StripLayer; seg: StripSeg } | null>(null);
  const [revoke, setRevoke] = useState<{ layer: string; from: string; to: string } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const L = strip.data?.package.lengthM ?? 20000;
  const v = view ?? { from: 0, to: L };
  useEffect(() => setView(null), [packageId]);

  const zoom = (factor: number, centre = (v.from + v.to) / 2) => {
    const span = Math.min(L, Math.max(200, (v.to - v.from) * factor));
    let from = Math.round(centre - span / 2);
    from = Math.max(0, Math.min(L - span, from));
    setView({ from, to: from + span });
  };
  const pan = (dir: number) => {
    const span = v.to - v.from;
    const from = Math.max(0, Math.min(L - span, v.from + dir * span * 0.5));
    setView({ from, to: from + span });
  };

  if (strip.error) return <ErrorMsg error={strip.error} />;
  if (!strip.data) return <Loading />;
  const segs = strip.data.package.segments;

  return (
    <div className="split">
      <div className="stack">
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>Layers along the chainage</h2>
              <div className="hint">
                {strip.data.live
                  ? 'As it stands now. Select any block to see the RFIs behind it.'
                  : `Approvals as they stood at the end of ${fmtDate(strip.data.asOf)}.`}
              </div>
            </div>
            <div className="row">
              <label className="field">
                <span>As on date</span>
                <input type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} max={new Date().toISOString().slice(0, 10)} />
              </label>
              {asOf && (
                <button className="btn" onClick={() => setAsOf('')} style={{ alignSelf: 'flex-end' }}>
                  Back to today
                </button>
              )}
            </div>
          </div>
          <StripView data={strip.data} view={v} selected={sel ? { layerId: sel.layer.id, from: sel.seg.from, to: sel.seg.to } : null} onSelect={(layer, seg) => setSel({ layer, seg })} />
          <div className="row" style={{ marginTop: 14, justifyContent: 'space-between' }}>
            <Legend />
            <div className="row">
              <span className="small muted mono-num">
                Showing {toLabel(v.from, segs)} to {toLabel(v.to, segs)}
              </span>
              <button className="btn" onClick={() => pan(-1)} disabled={v.from <= 0} aria-label="Move left">
                ‹
              </button>
              <button className="btn" onClick={() => zoom(0.5)} aria-label="Zoom in">
                Zoom in
              </button>
              <button className="btn" onClick={() => zoom(2)} disabled={v.to - v.from >= L} aria-label="Zoom out">
                Zoom out
              </button>
              <button className="btn" onClick={() => pan(1)} disabled={v.to >= L} aria-label="Move right">
                ›
              </button>
              <button className="btn" onClick={() => exportStripPng(strip.data!, v, `${strip.data!.package.code} strip view ${fmtDate(strip.data!.asOf)}`)}>
                Save as PNG
              </button>
            </div>
          </div>
        </section>
        <section className="panel">
          <h2 style={{ marginBottom: 10 }}>Km done by layer</h2>
          <div className="table-wrap">
            <table className="t">
              <thead>
                <tr>
                  <th>Layer</th>
                  <th className="num">Approved km</th>
                  <th className="num">Share of package</th>
                  <th className="num">At risk km</th>
                </tr>
              </thead>
              <tbody>
                {[...strip.data.layers].reverse().map((l) => (
                  <tr key={l.id}>
                    <td>
                      <b>{l.code}</b> <span className="muted">{l.name}</span>
                    </td>
                    <td className="num">{(l.doneM / 1000).toFixed(3)}</td>
                    <td className="num">{((l.doneM / L) * 100).toFixed(1)}%</td>
                    <td className="num">{l.atRiskM ? (l.atRiskM / 1000).toFixed(3) : '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="small muted" style={{ marginTop: 10 }}>
            Overlapping approvals are counted once. A stretch only counts when every layer below it is still approved.
          </p>
        </section>
      </div>
      <aside className="stack">
        <StretchPanel
          packageId={packageId}
          sel={sel}
          segs={segs}
          canRevoke={user?.role === 'ENGINEER' && user.packageIds.includes(packageId)}
          onZoom={() => sel && setView({ from: Math.max(0, sel.seg.from - 200), to: Math.min(L, sel.seg.to + 200) })}
          onRevoke={() => sel && setRevoke({ layer: sel.layer.code, from: sel.seg.label.split(' to ')[0], to: sel.seg.label.split(' to ')[1] })}
        />
      </aside>
      {revoke && (
        <RevokeModal
          packageId={packageId}
          initial={revoke}
          onClose={() => setRevoke(null)}
          onDone={(msg) => {
            setRevoke(null);
            setToast(msg);
            setSel(null);
            strip.reload();
          }}
        />
      )}
      {toast && <Toast message={toast} onDone={() => setToast(null)} />}
    </div>
  );
}

function StretchPanel({
  packageId,
  sel,
  canRevoke,
  onZoom,
  onRevoke,
}: {
  packageId: number;
  sel: { layer: StripLayer; seg: StripSeg } | null;
  segs: any[];
  canRevoke: boolean;
  onZoom: () => void;
  onRevoke: () => void;
}) {
  const details = useLoad<any>(sel ? `/packages/${packageId}/stretch?layer=${sel.layer.code}&from=${sel.seg.from}&to=${sel.seg.to}` : null);
  if (!sel) {
    return (
      <section className="panel">
        <h2>Selected stretch</h2>
        <p className="muted small" style={{ marginTop: 8 }}>
          Select a block in the strip to list its RFIs and approvals.
        </p>
      </section>
    );
  }
  const d = details.data;
  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2>
            {sel.layer.code} {sel.seg.label}
          </h2>
          <div className="hint">
            {STRIP_LABEL[sel.seg.status]}, {metres(sel.seg.to - sel.seg.from)}
          </div>
        </div>
        <button className="btn" onClick={onZoom}>
          Zoom to it
        </button>
      </div>
      {!d ? (
        <Loading />
      ) : (
        <>
          <h3 style={{ marginBottom: 6 }}>RFIs on this stretch</h3>
          {d.rfis.length === 0 ? (
            <p className="small muted">No RFI has been raised here for {sel.layer.code}.</p>
          ) : (
            <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
              {d.rfis.map((r: any) => (
                <li key={r.id} style={{ padding: '6px 0', borderBottom: '1px solid var(--line-soft)' }}>
                  <Link to={`/rfis/${r.id}`}>{r.number}</Link>{' '}
                  <span className={`badge b-${r.status}`}>{r.statusLabel}</span>
                  {r.atRisk && <span className="badge b-RISK">At risk</span>}
                  <div className="small muted mono-num">
                    {r.fromLabel} to {r.toLabel}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {d.approvals.length > 0 && (
            <>
              <h3 style={{ margin: '14px 0 6px' }}>Approval history</h3>
              <ul className="small" style={{ paddingLeft: 18, margin: 0 }}>
                {d.approvals.map((a: any, i: number) => (
                  <li key={i}>
                    {a.label}: approved {fmtDate(a.approvedAt)} under {a.rfiNumber}
                    {a.revokedAt && <b style={{ color: 'var(--rejected)' }}>, revoked {fmtDate(a.revokedAt)}</b>}
                  </li>
                ))}
              </ul>
            </>
          )}
          {canRevoke && sel.seg.status === 'APPROVED' && (
            <div style={{ marginTop: 16 }}>
              <button className="btn btn-danger" onClick={onRevoke}>
                Revoke this approval…
              </button>
              <p className="small muted" style={{ marginTop: 6 }}>
                Use when a lab test fails on an approved stretch. Every layer above it is flagged at risk.
              </p>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function RevokeModal({
  packageId,
  initial,
  onClose,
  onDone,
}: {
  packageId: number;
  initial: { layer: string; from: string; to: string };
  onClose: () => void;
  onDone: (msg: string) => void;
}) {
  const [f, setF] = useState({ ...initial, reason: '', labReference: '' });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post(`/packages/${packageId}/revocations`, f);
      onDone(
        `Revoked ${r.layer} on ${r.revoked.join(', ')}. ${r.atRisk.length ? `${r.atRisk.length} RFI(s) above are now at risk.` : 'Nothing above was affected.'}`,
      );
    } catch (e2) {
      setErr(e2);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={`Revoke ${initial.layer} approval`} onClose={onClose}>
      <form onSubmit={submit} className="stack">
        <ErrorMsg error={err} />
        <p className="small">You can revoke part of the stretch. The rest stays approved. This cannot be undone; the stretch must be inspected again.</p>
        <div className="row">
          <label className="field">
            <span>From</span>
            <input className="chainage" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} required />
          </label>
          <label className="field">
            <span>To</span>
            <input className="chainage" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} required />
          </label>
        </div>
        <label className="field">
          <span>Reason</span>
          <textarea value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="Field dry density 93.8% against 98% required" required />
        </label>
        <label className="field">
          <span>Lab report reference (optional)</span>
          <input value={f.labReference} onChange={(e) => setF({ ...f, labReference: e.target.value })} />
        </label>
        <div className="row">
          <button className="btn btn-danger" disabled={busy}>
            {busy ? 'Revoking…' : 'Revoke approval'}
          </button>
          <button type="button" className="btn btn-quiet" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------

function ProgressTab({ packageId }: { packageId: number }) {
  const { data, error } = useLoad<any>(`/packages/${packageId}/planned-vs-actual`);
  const [table, setTable] = useState(false);
  const rows = useMemo(() => {
    if (!data) return [];
    return data.dates.map((d: string, i: number) => {
      const r: any = { t: new Date(d).getTime() };
      for (const l of data.layers) {
        r[`${l.code}_p`] = l.planned[i];
        r[`${l.code}_a`] = l.actual[i];
      }
      return r;
    });
  }, [data]);
  if (error) return <ErrorMsg error={error} />;
  if (!data) return <Loading />;
  const nowT = new Date(data.now).getTime();
  const max = Math.max(1, ...data.layers.flatMap((l: any) => [...l.planned, ...l.actual.filter((x: any) => x !== null)]));

  return (
    <div className="stack">
      {!data.hasPlan && <div className="msg msg-info">No monthly plan has been loaded for this package. Load one under Monthly plan.</div>}
      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>Cumulative km by layer</h2>
            <div className="hint">Dashed line: plan. Solid line: approved km. Every layer uses the same scale, so they can be compared.</div>
          </div>
          <button className="btn" onClick={() => setTable(!table)}>
            {table ? 'Show charts' : 'Show as table'}
          </button>
        </div>
        {table ? (
          <div className="table-wrap">
            <table className="t">
              <thead>
                <tr>
                  <th>Week of</th>
                  {data.layers.map((l: any) => (
                    <th key={l.code} className="num" colSpan={2}>
                      {l.code} plan / actual
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r: any) => (
                  <tr key={r.t}>
                    <td>{fmtDate(new Date(r.t))}</td>
                    {data.layers.map((l: any) => [
                      <td key={`${l.code}p`} className="num">
                        {r[`${l.code}_p`].toFixed(2)}
                      </td>,
                      <td key={`${l.code}a`} className="num">
                        {r[`${l.code}_a`] === null ? '' : r[`${l.code}_a`].toFixed(2)}
                      </td>,
                    ])}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="grid-3">
            {data.layers.map((l: any) => (
              <figure key={l.code} style={{ margin: 0 }}>
                <figcaption className="row" style={{ justifyContent: 'space-between', marginBottom: 4 }}>
                  <b>
                    {l.code} <span className="muted" style={{ fontWeight: 400 }}>{l.actualKm.toFixed(3)} km</span>
                  </b>
                  <span className={`badge b-${l.schedule.status}`}>{scheduleText(l.schedule)}</span>
                </figcaption>
                <div style={{ height: 170 }}>
                  <ResponsiveContainer>
                    <LineChart data={rows} margin={{ top: 6, right: 8, bottom: 0, left: -18 }}>
                      <CartesianGrid stroke="#e5e8e2" vertical={false} />
                      <XAxis
                        dataKey="t"
                        type="number"
                        domain={['dataMin', 'dataMax']}
                        tickFormatter={(t) => new Date(t).toLocaleDateString('en-IN', { month: 'short' })}
                        tick={{ fontSize: 11, fill: '#6f787e' }}
                        stroke="#c4cac2"
                        tickCount={6}
                      />
                      <YAxis domain={[0, Math.ceil(max)]} tick={{ fontSize: 11, fill: '#6f787e' }} stroke="#c4cac2" width={40} />
                      <Tooltip
                        labelFormatter={(t) => fmtDate(new Date(Number(t)))}
                        formatter={(v: any, name: any) => [`${Number(v).toFixed(3)} km`, String(name).endsWith('_p') ? 'Planned' : 'Approved']}
                        contentStyle={{ fontSize: 12, borderRadius: 5, borderColor: '#d5d9d2' }}
                      />
                      <Line dataKey={`${l.code}_p`} stroke="#8a9197" strokeWidth={2} strokeDasharray="5 4" dot={false} isAnimationActive={false} />
                      <Line dataKey={`${l.code}_a`} stroke="#1f262b" strokeWidth={2} dot={false} connectNulls={false} isAnimationActive={false} />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
                <div className="small muted">
                  Plan expects {l.schedule.plannedKmToday.toFixed(3)} km by {fmtDate(new Date(nowT))}.
                </div>
              </figure>
            ))}
          </div>
        )}
      </section>
      <p className="small muted">
        Days behind: the date on which the plan expected the km done today, counted back from today. Days ahead: how long until the plan expects
        the km already done.
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------

function StuckTab({ packageId }: { packageId: number }) {
  const { data, error } = useLoad<any>(`/packages/${packageId}/stuck`);
  if (error) return <ErrorMsg error={error} />;
  if (!data) return <Loading />;
  return (
    <div className="stack">
      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>Stuck stretches</h2>
            <div className="hint">A layer approved more than {data.thresholdDays} days ago where the next layer has not started.</div>
          </div>
          <span className="small muted">{data.stuck.length} stretches</span>
        </div>
        {data.stuck.length === 0 ? (
          <div className="empty">Nothing is stuck.</div>
        ) : (
          <div className="table-wrap">
            <table className="t">
              <thead>
                <tr>
                  <th>Layer done</th>
                  <th>Chainage</th>
                  <th className="num">Length</th>
                  <th>Waiting for</th>
                  <th className="num">Idle for</th>
                  <th>Latest approval</th>
                </tr>
              </thead>
              <tbody>
                {data.stuck.map((s: any, i: number) => (
                  <tr key={i}>
                    <td>
                      <b>{s.layer}</b>
                    </td>
                    <td className="mono-num">{s.label}</td>
                    <td className="num">{metres(s.lengthM)}</td>
                    <td>{s.nextLayer} not started</td>
                    <td className="num">{s.idleDays === s.maxIdleDays ? `${s.idleDays} days` : `${s.idleDays} to ${s.maxIdleDays} days`}</td>
                    <td>{fmtDate(s.lastApprovedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>Waiting for inspection</h2>
            <div className="hint">RFIs submitted more than {data.thresholdHours} hours ago and not yet inspected.</div>
          </div>
        </div>
        <RfiTable rows={data.waiting} showPackage={false} empty={`No RFI has waited more than ${data.thresholdHours} hours.`} />
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------

function PlanTab({ packageId }: { packageId: number }) {
  const { user } = useAuth();
  const plan = useLoad<any>(`/packages/${packageId}/plan`);
  const [csv, setCsv] = useState('');
  const [fileName, setFileName] = useState('plan.csv');
  const [err, setErr] = useState<unknown>(null);
  const [ok, setOk] = useState('');
  const canUpload = user?.role === 'PM' || user?.role === 'ADMIN';

  const upload = async () => {
    setErr(null);
    setOk('');
    try {
      await api.post(`/packages/${packageId}/plan`, { csv, fileName });
      setOk('Plan loaded. The dashboard now compares against it.');
      setCsv('');
      plan.reload();
    } catch (e) {
      setErr(e);
    }
  };
  if (!plan.data) return <Loading />;
  const p = plan.data;
  return (
    <div className="stack">
      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>Current plan</h2>
            <div className="hint">
              {p.upload ? `Loaded ${fmtDateTime(p.upload.uploadedAt)} by ${p.upload.uploadedBy} from ${p.upload.fileName}` : 'No plan loaded yet'}
            </div>
          </div>
          {p.upload && (
            <button className="btn" onClick={() => setCsv(p.csv)}>
              Copy into the editor
            </button>
          )}
        </div>
        {p.months.length > 0 && (
          <div className="table-wrap">
            <table className="t">
              <thead>
                <tr>
                  <th>Planned km in month</th>
                  {p.months.map((m: string) => (
                    <th key={m} className="num">
                      {new Date(`${m}-01`).toLocaleDateString('en-IN', { month: 'short', year: '2-digit' })}
                    </th>
                  ))}
                  <th className="num">Total</th>
                </tr>
              </thead>
              <tbody>
                {p.layers.map((l: any) => (
                  <tr key={l.code}>
                    <td>
                      <b>{l.code}</b>
                    </td>
                    {l.values.map((v: number, i: number) => (
                      <td key={i} className="num">
                        {v ? v.toFixed(2) : ''}
                      </td>
                    ))}
                    <td className="num">
                      <b>{l.values.reduce((a: number, b: number) => a + b, 0).toFixed(2)}</b>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {canUpload && (
        <section className="panel">
          <h2 style={{ marginBottom: 6 }}>Load a new monthly plan</h2>
          <p className="small muted">
            CSV with a header row <code>month,layer,planned_km</code>, one row per layer per month, for example <code>2026-12,WMM,2.5</code>. Loading a
            plan replaces the current one; earlier plans stay in the audit trail.
          </p>
          <ErrorMsg error={err} />
          {ok && <div className="msg msg-ok">{ok}</div>}
          <div className="row" style={{ marginBottom: 8 }}>
            <input
              type="file"
              accept=".csv,text/csv"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (f) {
                  setFileName(f.name);
                  setCsv(await f.text());
                }
              }}
            />
          </div>
          <textarea value={csv} onChange={(e) => setCsv(e.target.value)} rows={8} style={{ width: '100%' }} placeholder={'month,layer,planned_km\n2026-12,WMM,2.5'} />
          <div className="row" style={{ marginTop: 8 }}>
            <button className="btn btn-primary" onClick={upload} disabled={!csv.trim()}>
              Load plan
            </button>
          </div>
        </section>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------

function RevocationsTab({ packageId }: { packageId: number }) {
  const { data } = useLoad<any[]>(`/packages/${packageId}/revocations`);
  if (!data) return <Loading />;
  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2>Revoked approvals</h2>
          <div className="hint">When a lab test fails on an approved stretch, the engineer revokes it from the strip view. Layers above are flagged at risk.</div>
        </div>
      </div>
      {data.length === 0 ? (
        <div className="empty">No approval on this package has been revoked.</div>
      ) : (
        <div className="table-wrap">
          <table className="t">
            <thead>
              <tr>
                <th>When</th>
                <th>Layer and stretch</th>
                <th>Reason</th>
                <th>By</th>
                <th>RFIs put at risk</th>
              </tr>
            </thead>
            <tbody>
              {data.map((r) => (
                <tr key={r.id}>
                  <td>{fmtDateTime(r.revokedAt)}</td>
                  <td>
                    <b>{r.layer}</b> <span className="mono-num">{r.range}</span>
                  </td>
                  <td>
                    {r.reason}
                    {r.labReference && <div className="muted small">Lab ref. {r.labReference}</div>}
                  </td>
                  <td>{r.revokedBy}</td>
                  <td>
                    {r.affected.length === 0
                      ? 'None'
                      : r.affected.map((a: any) => (
                          <div key={a.id}>
                            <Link to={`/rfis/${a.id}`}>{a.rfi_number}</Link>
                          </div>
                        ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
