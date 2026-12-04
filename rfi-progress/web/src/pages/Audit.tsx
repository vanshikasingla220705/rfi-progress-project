import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ErrorMsg, Loading } from '../components/ui';
import { fmtDateTime } from '../format';
import { useLoad } from '../hooks';

const ENTITIES = ['', 'rfi', 'approved_stretch', 'revocation', 'plan_upload', 'app_user', 'package', 'layer', 'setting', 'chainage_equation'];

function Values({ v }: { v: Record<string, unknown> }) {
  const keys = Object.keys(v ?? {});
  if (!keys.length) return <span className="muted">-</span>;
  return (
    <span className="small">
      {keys.slice(0, 8).map((k) => (
        <span key={k} style={{ display: 'block' }}>
          <span className="muted">{k}:</span> {v[k] === null ? 'null' : typeof v[k] === 'object' ? JSON.stringify(v[k]) : String(v[k])}
        </span>
      ))}
      {keys.length > 8 && <span className="muted">and {keys.length - 8} more</span>}
    </span>
  );
}

export default function Audit() {
  const [f, setF] = useState({ entity: '', user: '', action: '' });
  const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v) as [string, string][]);
  qs.set('limit', '200');
  const { data, error } = useLoad<any[]>(`/audit?${qs}`);
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Audit trail</h1>
          <div className="sub">Every change to every record: who, what, the old value, the new value and when. Written by the database itself and append-only.</div>
        </div>
      </div>
      <div className="filters">
        <label className="field">
          <span>Record type</span>
          <select value={f.entity} onChange={(e) => setF({ ...f, entity: e.target.value })}>
            {ENTITIES.map((x) => (
              <option key={x} value={x}>
                {x || 'All'}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>User</span>
          <input value={f.user} onChange={(e) => setF({ ...f, user: e.target.value })} placeholder="eng1" />
        </label>
        <label className="field">
          <span>Action</span>
          <input value={f.action} onChange={(e) => setF({ ...f, action: e.target.value })} placeholder="approve" />
        </label>
      </div>
      <ErrorMsg error={error} />
      <section className="panel" style={{ padding: 0 }}>
        {!data ? (
          <Loading />
        ) : (
          <div className="table-wrap">
            <table className="t">
              <thead>
                <tr>
                  <th>When (IST)</th>
                  <th>Who</th>
                  <th>What</th>
                  <th>Record</th>
                  <th>Old value</th>
                  <th>New value</th>
                </tr>
              </thead>
              <tbody>
                {data.map((a) => (
                  <tr key={a.id}>
                    <td className="small">{fmtDateTime(a.at)}</td>
                    <td className="small">{a.fullName ?? a.username ?? 'system'}</td>
                    <td className="small">
                      {a.action ?? '-'}
                      <div className="muted">{a.op.toLowerCase()}</div>
                    </td>
                    <td className="small">
                      {a.entity === 'rfi' ? <Link to={`/rfis/${a.entityId}`}>rfi #{a.entityId}</Link> : `${a.entity} #${a.entityId}`}
                    </td>
                    <td>
                      <Values v={a.oldValues} />
                    </td>
                    <td>
                      <Values v={a.newValues} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
