import { Link, useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth';
import { RfiTable } from '../components/RfiTable';
import { ErrorMsg, Loading } from '../components/ui';
import { useLoad } from '../hooks';

const STATUS_OPTIONS: [string, string][] = [
  ['', 'Any status'],
  ['SUBMITTED,SCHEDULED,INSPECTED', 'Open (waiting on the engineer)'],
  ['DRAFT', 'Draft'],
  ['SUBMITTED', 'Submitted'],
  ['SCHEDULED', 'Scheduled'],
  ['INSPECTED', 'Inspected'],
  ['APPROVED', 'Approved'],
  ['PARTLY_APPROVED', 'Partly approved'],
  ['REJECTED', 'Rejected'],
];

export default function RfiList() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const inbox = params.get('inbox') === '1';
  const f = {
    packageId: params.get('packageId') ?? '',
    layer: params.get('layer') ?? '',
    status: params.get('status') ?? (inbox ? 'SUBMITTED,SCHEDULED,INSPECTED' : ''),
    q: params.get('q') ?? '',
    atRisk: params.get('atRisk') === 'true',
    overdue: params.get('overdue') === 'true',
  };
  const set = (k: string, v: string | boolean) => {
    const next = new URLSearchParams(params);
    next.delete('inbox');
    if (v === '' || v === false) next.delete(k);
    else next.set(k, String(v));
    if (inbox && k !== 'status' && !next.has('status')) next.set('status', 'SUBMITTED,SCHEDULED,INSPECTED');
    setParams(next, { replace: true });
  };
  const qs = new URLSearchParams();
  Object.entries(f).forEach(([k, v]) => v && qs.set(k, String(v)));
  const rfis = useLoad<any[]>(`/rfis?${qs.toString()}`);
  const pkgs = useLoad<any[]>('/packages');
  const layers = useLoad<any[]>('/layers');

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>{inbox ? 'My inspections' : 'RFIs'}</h1>
          <div className="sub">
            {inbox ? 'RFIs on your packages waiting for you to schedule, inspect or decide.' : 'Every request for inspection you can see, newest first.'}
          </div>
        </div>
        {user?.role === 'CONTRACTOR' && (
          <Link className="btn btn-primary" to="/rfis/new">
            Raise an RFI
          </Link>
        )}
      </div>
      <div className="filters">
        <label className="field">
          <span>Package</span>
          <select value={f.packageId} onChange={(e) => set('packageId', e.target.value)}>
            <option value="">All packages</option>
            {(pkgs.data ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.code}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Layer</span>
          <select value={f.layer} onChange={(e) => set('layer', e.target.value)}>
            <option value="">All layers</option>
            {(layers.data ?? []).map((l) => (
              <option key={l.id} value={l.code}>
                {l.code} {l.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Status</span>
          <select value={f.status} onChange={(e) => set('status', e.target.value)}>
            {STATUS_OPTIONS.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Search</span>
          <input type="search" placeholder="RFI number or text" value={f.q} onChange={(e) => set('q', e.target.value)} />
        </label>
        <label className="row small" style={{ gap: 6, paddingBottom: 8 }}>
          <input type="checkbox" checked={f.overdue} onChange={(e) => set('overdue', e.target.checked)} /> Waiting over 48 h
        </label>
        <label className="row small" style={{ gap: 6, paddingBottom: 8 }}>
          <input type="checkbox" checked={f.atRisk} onChange={(e) => set('atRisk', e.target.checked)} /> At risk
        </label>
      </div>
      <section className="panel" style={{ padding: 0 }}>
        <ErrorMsg error={rfis.error} />
        {!rfis.data ? <Loading /> : <RfiTable rows={rfis.data} empty={inbox ? 'Nothing is waiting for you.' : 'No RFIs match these filters.'} />}
      </section>
      {rfis.data && rfis.data.length >= 300 && <p className="small muted">Showing the newest 300. Narrow the filters to see others.</p>}
    </div>
  );
}
