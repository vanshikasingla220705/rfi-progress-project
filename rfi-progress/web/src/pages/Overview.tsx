import { Link } from 'react-router-dom';
import { useAuth } from '../auth';
import { MiniStrip } from '../components/StripView';
import { ErrorMsg, Loading } from '../components/ui';
import { scheduleText } from '../format';
import { useLoad } from '../hooks';

function PackageRow({ p }: { p: any }) {
  const strip = useLoad(`/packages/${p.id}/strip`);
  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2>
            <Link to={`/packages/${p.id}`} style={{ color: 'inherit' }}>
              {p.code}
            </Link>{' '}
            <span className="muted" style={{ fontWeight: 400 }}>
              {p.name}
            </span>
          </h2>
          <div className="small muted">
            {p.lengthKm.toFixed(3)} km{p.hasEquation ? ', includes a chainage realignment' : ''}
          </div>
        </div>
        <Link className="btn" to={`/packages/${p.id}`}>
          Open strip view
        </Link>
      </div>
      {strip.data && <MiniStrip data={strip.data} />}
      <div className="table-wrap" style={{ marginTop: 14 }}>
        <table className="t">
          <thead>
            <tr>
              <th>Layer</th>
              {p.layers.map((l: any) => (
                <th key={l.code} className="num">
                  {l.code}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Done, from approvals</td>
              {p.layers.map((l: any) => (
                <td key={l.code} className="num">
                  {l.actualKm.toFixed(3)} km
                </td>
              ))}
            </tr>
            <tr>
              <td>Against the plan</td>
              {p.layers.map((l: any) => (
                <td key={l.code} className="num">
                  <span className={`badge b-${l.schedule.status}`}>{scheduleText(l.schedule)}</span>
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
      <div className="row small" style={{ marginTop: 12, gap: 18 }}>
        <Link to={`/rfis?packageId=${p.id}&status=SUBMITTED,SCHEDULED,INSPECTED`}>{p.openRfis} open RFIs</Link>
        <Link to={`/packages/${p.id}?tab=stuck`} style={p.overdueInspections ? { color: 'var(--rejected)' } : undefined}>
          {p.overdueInspections} waiting over 48 h
        </Link>
        <Link to={`/packages/${p.id}?tab=stuck`}>{p.stuckStretches} stuck stretches</Link>
        <Link to={`/rfis?packageId=${p.id}&atRisk=true`} style={p.atRisk ? { color: '#8a5600' } : undefined}>
          {p.atRisk} at risk
        </Link>
        {p.waitingCorrections > 0 && <Link to={`/rfis?packageId=${p.id}&status=DRAFT`}>{p.waitingCorrections} corrections to submit</Link>}
      </div>
    </section>
  );
}

export default function Overview() {
  const { user } = useAuth();
  const { data, error } = useLoad<any[]>('/overview');
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Overview</h1>
          <div className="sub">Progress on each package, worked out only from approved RFIs.</div>
        </div>
        {user?.role === 'CONTRACTOR' && (
          <Link className="btn btn-primary" to="/rfis/new">
            Raise an RFI
          </Link>
        )}
      </div>
      <ErrorMsg error={error} />
      {!data ? <Loading /> : data.length === 0 ? <div className="panel empty">You are not assigned to any package yet.</div> : data.map((p) => <PackageRow key={p.id} p={p} />)}
    </div>
  );
}
