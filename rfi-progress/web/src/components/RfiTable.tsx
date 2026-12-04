import { useNavigate } from 'react-router-dom';
import { fmtDateTime, hoursText, metres } from '../format';
import { RiskBadge, StatusBadge } from './ui';

export function RfiTable({ rows, showPackage = true, empty = 'No RFIs match.' }: { rows: any[]; showPackage?: boolean; empty?: string }) {
  const nav = useNavigate();
  if (!rows.length) return <div className="empty">{empty}</div>;
  return (
    <div className="table-wrap">
      <table className="t">
        <thead>
          <tr>
            <th>RFI number</th>
            {showPackage && <th>Package</th>}
            <th>Layer</th>
            <th>Chainage</th>
            <th className="num">Length</th>
            <th>Status</th>
            <th>Last change</th>
            <th className="num">Waiting</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="clickable" onClick={() => nav(`/rfis/${r.id}`)}>
              <td>
                <a
                  href={`/rfis/${r.id}`}
                  onClick={(e) => {
                    e.preventDefault();
                    nav(`/rfis/${r.id}`);
                  }}
                >
                  {r.number}
                </a>
              </td>
              {showPackage && <td>{r.packageCode}</td>}
              <td>{r.layerCode}</td>
              <td className="mono-num">
                {r.fromLabel} to {r.toLabel}
              </td>
              <td className="num">{metres(r.lengthM)}</td>
              <td>
                <span className="row" style={{ gap: 6 }}>
                  <StatusBadge status={r.status} />
                  {r.isCorrection && r.status === 'DRAFT' && <span className="small muted">correction</span>}
                  {r.atRisk && <RiskBadge reason={r.atRiskReason} />}
                </span>
              </td>
              <td className="small">
                {fmtDateTime(r.lastActionAt)}
                <div className="muted">{r.lastActionBy}</div>
              </td>
              <td className="num">
                {r.hoursWaiting !== null ? <span className={r.overdue ? 'badge b-OVERDUE' : undefined}>{hoursText(r.hoursWaiting)}</span> : '-'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
