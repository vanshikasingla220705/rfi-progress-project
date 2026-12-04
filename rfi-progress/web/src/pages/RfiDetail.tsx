import { FormEvent, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { ApiError, api } from '../api';
import { useAuth } from '../auth';
import { ErrorMsg, Loading, RiskBadge, StatusBadge, Toast } from '../components/ui';
import { STATUS_LABEL, fmtDateTime, fromIstInput, hoursText, istInputValue, metres } from '../format';
import { useLoad } from '../hooks';

const FLOW = ['DRAFT', 'SUBMITTED', 'SCHEDULED', 'INSPECTED', 'DECIDED'];
const FLOW_LABEL: Record<string, string> = {
  DRAFT: 'Draft',
  SUBMITTED: 'Submitted',
  SCHEDULED: 'Scheduled',
  INSPECTED: 'Inspected',
  DECIDED: 'Decision',
};

function Steps({ status }: { status: string }) {
  const decided = ['APPROVED', 'REJECTED', 'PARTLY_APPROVED'].includes(status);
  const idx = decided ? 4 : FLOW.indexOf(status);
  return (
    <ol className="steps" aria-label="Progress of this RFI">
      {FLOW.map((s, i) => {
        const cls = i < idx ? 'done' : i === idx ? (decided ? (status === 'REJECTED' ? 'done end-bad' : 'done') : 'current') : '';
        const label = i === 4 && decided ? (status === 'APPROVED' ? 'Approved' : status === 'REJECTED' ? 'Rejected' : 'Partly approved') : FLOW_LABEL[s];
        return (
          <li key={s} className={cls} aria-current={i === idx ? 'step' : undefined}>
            <span className="dot">{i < idx || decided ? '✓' : i + 1}</span>
            {label}
          </li>
        );
      })}
    </ol>
  );
}

const FIELD_NAMES: Record<string, string> = {
  status: 'Status',
  from_m: 'From (m)',
  to_m: 'To (m)',
  description: 'Work done',
  inspection_planned_at: 'Inspection planned',
  inspection_notes: 'Inspection notes',
  decision_remarks: 'Remarks',
  approved_from_m: 'Approved from (m)',
  approved_to_m: 'Approved to (m)',
  at_risk: 'At risk',
  at_risk_reason: 'At risk because',
};
const SHOW = Object.keys(FIELD_NAMES);
const ACTION_TEXT: Record<string, string> = {
  'rfi.create': 'Created as a draft',
  'rfi.create_and_submit': 'Raised and submitted',
  'rfi.submit': 'Submitted',
  'rfi.edit_draft': 'Draft edited',
  'rfi.schedule': 'Inspection scheduled',
  'rfi.inspect': 'Inspection recorded',
  'rfi.approve': 'Approved',
  'rfi.reject': 'Rejected',
  'rfi.partly_approve': 'Partly approved',
  'rfi.resubmit': 'Resubmitted',
  'stretch.revoke': 'Flag changed after a revocation',
};

/** Audit values in words: statuses by name, timestamps in IST, yes/no for flags. */
function show(key: string, v: unknown): string {
  if (key === 'status') return STATUS_LABEL[String(v)] ?? String(v);
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v)) return fmtDateTime(v);
  return String(v);
}

function History({ items }: { items: any[] }) {
  return (
    <div>
      {items.map((h) => {
        const keys = Object.keys({ ...h.old_values, ...h.new_values }).filter((k) => SHOW.includes(k));
        const created = h.op === 'INSERT';
        return (
          <div key={h.id} className="history-item">
            <b>{created ? (h.new_values?.parent_id ? 'Revision created' : 'Created') : h.action === 'rfi.create_and_submit' ? 'Submitted' : ACTION_TEXT[h.action] ?? h.action ?? h.op}</b> <span className="muted">by {h.full_name ?? h.username ?? 'system'}</span>
            <div className="muted">{fmtDateTime(h.at)} IST</div>
            {!created && keys.length > 0 && (
              <dl className="diff">
                {keys.map((k) => (
                  <div key={k} style={{ display: 'contents' }}>
                    <dt>{FIELD_NAMES[k]}</dt>
                    <dd>
                      {h.old_values[k] !== null && h.old_values[k] !== undefined && <del>{show(k, h.old_values[k])}</del>}{' '}
                      <ins>{h.new_values[k] === null ? '(cleared)' : show(k, h.new_values[k])}</ins>
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </div>
        );
      })}
    </div>
  );
}

export default function RfiDetail() {
  const { id } = useParams();
  const loc = useLocation();
  const nav = useNavigate();
  const { user } = useAuth();
  const { data: r, error, reload, setData } = useLoad<any>(`/rfis/${id}`);
  const [toast, setToast] = useState<string | null>((loc.state as any)?.flash ?? null);
  const [actErr, setActErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState<any>({});

  useEffect(() => {
    if (!r) return;
    setForm({
      inspectionPlannedAt: istInputValue(new Date(Date.now() + 86400_000)),
      notes: '',
      remarks: '',
      decision: 'approve',
      approvedFrom: r.fromLabel,
      approvedTo: r.toLabel,
      from: r.fromLabel,
      to: r.toLabel,
      description: r.description,
    });
    setActErr(null);
  }, [r?.id, r?.version]); // eslint-disable-line react-hooks/exhaustive-deps

  if (error) return <div className="page"><ErrorMsg error={error} /></div>;
  if (!r) return <div className="page"><Loading /></div>;

  const run = async (action: string, body: object, done: string) => {
    setBusy(true);
    setActErr(null);
    try {
      const res = await api.post(`/rfis/${r.id}/actions/${action}`, { version: r.version, ...body });
      if (res.id !== r.id) nav(`/rfis/${res.id}`, { state: { flash: done } });
      else {
        setData(res);
        setToast(done);
      }
    } catch (e) {
      setActErr(e);
    } finally {
      setBusy(false);
    }
  };

  const saveDraft = async (submitAfter: boolean) => {
    setBusy(true);
    setActErr(null);
    try {
      let res = await api.patch(`/rfis/${r.id}`, { from: form.from, to: form.to, description: form.description, version: r.version });
      if (submitAfter) res = await api.post(`/rfis/${r.id}/actions/submit`, { version: res.version });
      setData(res);
      setToast(submitAfter ? `${r.number} submitted for inspection` : 'Draft saved');
    } catch (e) {
      setActErr(e);
    } finally {
      setBusy(false);
    }
  };

  const del = async () => {
    if (!confirm(`Delete draft ${r.number}?`)) return;
    try {
      await api.del(`/rfis/${r.id}`);
      nav('/rfis');
    } catch (e) {
      setActErr(e);
    }
  };

  const stale = actErr instanceof ApiError && actErr.code === 'STALE';
  const can = (a: string) => r.actions.includes(a);
  const decide = (e: FormEvent) => {
    e.preventDefault();
    if (form.decision === 'approve') run('approve', { remarks: form.remarks }, `${r.number} approved`);
    if (form.decision === 'reject') run('reject', { remarks: form.remarks }, `${r.number} rejected`);
    if (form.decision === 'partly')
      run('partly-approve', { remarks: form.remarks, approvedFrom: form.approvedFrom, approvedTo: form.approvedTo }, `${r.number} partly approved. The rest was sent back to the contractor as a new revision.`);
  };

  const showActions = r.canEditDraft || r.actions.length > 0;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="crumb">
            <Link to="/rfis">RFIs</Link> / <Link to={`/packages/${r.packageId}`}>{r.packageCode}</Link>
          </div>
          <h1 className="row" style={{ gap: 12 }}>
            {r.number}
            <StatusBadge status={r.status} />
            {r.atRisk && <RiskBadge reason={r.atRiskReason} />}
          </h1>
          <div className="sub mono-num">
            {r.layerName} ({r.layerCode}), {r.fromLabel} to {r.toLabel}, {metres(r.lengthM)}
          </div>
        </div>
        <button className="btn" onClick={reload}>
          Refresh
        </button>
      </div>

      {r.atRisk && (
        <div className="msg msg-warn">
          <p>
            <b>At risk.</b> {r.atRiskReason}. Work on this layer sits on a stretch that is no longer approved below, so it does not count towards
            progress until the layer below is approved again.
          </p>
        </div>
      )}
      {r.overdue && (
        <div className="msg msg-error">
          <p>Waiting {hoursText(r.hoursWaiting)} since submission, more than 48 hours, without an inspection.</p>
        </div>
      )}

      <div className="split">
        <div className="stack">
          <section className="panel">
            <Steps status={r.status} />
          </section>
          <section className="panel">
            <h2 style={{ marginBottom: 10 }}>Details</h2>
            <dl className="facts">
              <dt>Work done</dt>
              <dd>{r.description || '-'}</dd>
              <dt>Raised</dt>
              <dd>
                {fmtDateTime(r.createdAt)} by {r.createdBy}
              </dd>
              {r.submittedAt && (
                <>
                  <dt>Submitted</dt>
                  <dd>
                    {fmtDateTime(r.submittedAt)} by {r.submittedBy}
                  </dd>
                </>
              )}
              {r.scheduledAt && (
                <>
                  <dt>Inspection planned</dt>
                  <dd>
                    {fmtDateTime(r.inspectionPlannedAt)} (scheduled by {r.scheduledBy})
                  </dd>
                </>
              )}
              {r.inspectedAt && (
                <>
                  <dt>Inspected</dt>
                  <dd>
                    {fmtDateTime(r.inspectedAt)} by {r.inspectedBy}: {r.inspectionNotes}
                  </dd>
                </>
              )}
              {r.decidedAt && (
                <>
                  <dt>Decision</dt>
                  <dd>
                    {r.statusLabel} {fmtDateTime(r.decidedAt)} by {r.decidedBy}
                    {r.approvedRangeLabel && r.status === 'PARTLY_APPROVED' && <>. Approved part: {r.approvedRangeLabel}</>}
                    {r.decisionRemarks && <div className="muted">{r.decisionRemarks}</div>}
                  </dd>
                </>
              )}
            </dl>
          </section>

          {r.stretches.length > 0 && (
            <section className="panel">
              <h2 style={{ marginBottom: 10 }}>Approved stretches from this RFI</h2>
              <table className="t">
                <thead>
                  <tr>
                    <th>Chainage</th>
                    <th>Approved</th>
                    <th>Now</th>
                  </tr>
                </thead>
                <tbody>
                  {r.stretches.map((s: any, i: number) => (
                    <tr key={i}>
                      <td className="mono-num">{s.label}</td>
                      <td>{fmtDateTime(s.approvedAt)}</td>
                      <td>
                        {s.revokedAt ? (
                          <span style={{ color: 'var(--rejected)' }}>
                            Revoked {fmtDateTime(s.revokedAt)} by {s.revokedBy}: {s.revokeReason}
                          </span>
                        ) : (
                          'Counts towards progress'
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}

          {r.revisions.length > 1 && (
            <section className="panel">
              <h2 style={{ marginBottom: 10 }}>Revisions of {r.number.split('/').slice(0, 3).join('/')}</h2>
              <table className="t">
                <thead>
                  <tr>
                    <th>Number</th>
                    <th>Chainage</th>
                    <th>Status</th>
                    <th>Why it exists</th>
                  </tr>
                </thead>
                <tbody>
                  {r.revisions.map((x: any) => (
                    <tr key={x.id} className="clickable" onClick={() => nav(`/rfis/${x.id}`)} style={x.id === r.id ? { background: '#fffbe8' } : undefined}>
                      <td>
                        <Link to={`/rfis/${x.id}`}>{x.number}</Link>
                      </td>
                      <td className="mono-num">
                        {x.fromLabel} to {x.toLabel}
                      </td>
                      <td>
                        <StatusBadge status={x.status} />
                      </td>
                      <td className="small">{x.revision === 0 ? 'Original request' : x.isCorrection ? 'Rejected part of a partial approval' : 'Resubmitted after rejection'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}

          <section className="panel">
            <h2 style={{ marginBottom: 10 }}>Audit trail</h2>
            <p className="small muted">Every change, with who made it, the old and new values, and when. It cannot be edited or deleted.</p>
            <History items={r.history} />
          </section>
        </div>

        <aside className="stack">
          {showActions ? (
            <section className="action-box">
              {stale && (
                <div className="msg msg-warn">
                  <p>{(actErr as ApiError).message}</p>
                  <button className="btn" style={{ marginTop: 8 }} onClick={reload}>
                    Load the latest version
                  </button>
                </div>
              )}
              {!stale && <ErrorMsg error={actErr} />}

              {r.canEditDraft && (
                <div className="stack">
                  <h2>{r.isCorrection ? 'Correct and submit' : 'Draft'}</h2>
                  {r.isCorrection && <p className="small">This is the rejected part of an inspection. Fix the work, then submit it for inspection again.</p>}
                  <div className="row">
                    <label className="field">
                      <span>From</span>
                      <input className="chainage" value={form.from ?? ''} disabled={r.isCorrection} onChange={(e) => setForm({ ...form, from: e.target.value })} />
                    </label>
                    <label className="field">
                      <span>To</span>
                      <input className="chainage" value={form.to ?? ''} disabled={r.isCorrection} onChange={(e) => setForm({ ...form, to: e.target.value })} />
                    </label>
                  </div>
                  <label className="field">
                    <span>Work done</span>
                    <textarea value={form.description ?? ''} onChange={(e) => setForm({ ...form, description: e.target.value })} />
                  </label>
                  <div className="row">
                    <button className="btn btn-primary" disabled={busy} onClick={() => saveDraft(true)}>
                      Submit for inspection
                    </button>
                    <button className="btn" disabled={busy} onClick={() => saveDraft(false)}>
                      Save draft
                    </button>
                    {r.canDeleteDraft && (
                      <button className="btn btn-quiet" onClick={del}>
                        Delete
                      </button>
                    )}
                  </div>
                </div>
              )}

              {can('schedule') && (
                <form
                  className="stack"
                  onSubmit={(e) => {
                    e.preventDefault();
                    run('schedule', { inspectionPlannedAt: fromIstInput(form.inspectionPlannedAt) }, 'Inspection scheduled');
                  }}
                >
                  <h2>Schedule the inspection</h2>
                  <label className="field">
                    <span>Date and time (IST)</span>
                    <input type="datetime-local" value={form.inspectionPlannedAt ?? ''} onChange={(e) => setForm({ ...form, inspectionPlannedAt: e.target.value })} required />
                  </label>
                  <button className="btn btn-primary" disabled={busy}>
                    Schedule inspection
                  </button>
                </form>
              )}

              {can('inspect') && (
                <form
                  className="stack"
                  onSubmit={(e) => {
                    e.preventDefault();
                    run('inspect', { notes: form.notes }, 'Inspection recorded. Now record your decision.');
                  }}
                >
                  <h2>Record the inspection</h2>
                  <label className="field">
                    <span>What you checked on site</span>
                    <textarea value={form.notes ?? ''} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder="Levels checked at 25 m intervals; density tests at 3 locations" required />
                  </label>
                  <button className="btn btn-primary" disabled={busy}>
                    Record inspection
                  </button>
                </form>
              )}

              {can('approve') && (
                <form className="stack" onSubmit={decide}>
                  <h2>Decision</h2>
                  <div className="stack" role="radiogroup" aria-label="Decision">
                    {[
                      ['approve', `Approve the whole range, ${r.fromLabel} to ${r.toLabel}`],
                      ['partly', 'Approve part of the range and reject the rest'],
                      ['reject', 'Reject'],
                    ].map(([v, l]) => (
                      <label key={v} className="radio">
                        <input type="radio" name="decision" value={v} checked={form.decision === v} onChange={() => setForm({ ...form, decision: v })} />
                        <span>{l}</span>
                      </label>
                    ))}
                  </div>
                  {form.decision === 'partly' && (
                    <div className="row">
                      <label className="field">
                        <span>Approved from</span>
                        <input className="chainage" value={form.approvedFrom} onChange={(e) => setForm({ ...form, approvedFrom: e.target.value })} required />
                      </label>
                      <label className="field">
                        <span>Approved to</span>
                        <input className="chainage" value={form.approvedTo} onChange={(e) => setForm({ ...form, approvedTo: e.target.value })} required />
                      </label>
                    </div>
                  )}
                  <label className="field">
                    <span>{form.decision === 'approve' ? 'Remarks (optional)' : form.decision === 'reject' ? 'Reason for rejection' : 'Reason the rest is rejected'}</span>
                    <textarea value={form.remarks ?? ''} onChange={(e) => setForm({ ...form, remarks: e.target.value })} required={form.decision !== 'approve'} />
                  </label>
                  <button className={form.decision === 'reject' ? 'btn btn-danger' : 'btn btn-approve'} disabled={busy}>
                    {form.decision === 'approve' ? 'Approve' : form.decision === 'reject' ? 'Reject' : 'Approve part'}
                  </button>
                  {form.decision === 'partly' && <p className="small muted">The rejected part goes back to the contractor as a new revision of this RFI.</p>}
                </form>
              )}

              {can('resubmit') && (
                <form
                  className="stack"
                  onSubmit={(e) => {
                    e.preventDefault();
                    run('resubmit', { description: form.description }, 'Resubmitted as a new revision');
                  }}
                >
                  <h2>Correct and resubmit</h2>
                  <p className="small">
                    Rejected: {r.decisionRemarks}. Once the work is fixed, resubmit it. It becomes revision R{r.revisions.length} of the same number.
                  </p>
                  <label className="field">
                    <span>What was corrected</span>
                    <textarea value={form.description ?? ''} onChange={(e) => setForm({ ...form, description: e.target.value })} required />
                  </label>
                  <button className="btn btn-primary" disabled={busy}>
                    Resubmit
                  </button>
                </form>
              )}
            </section>
          ) : (
            <section className="panel small muted">
              {user?.role === 'ENGINEER' && !user.packageIds.includes(r.packageId)
                ? 'You are not assigned to this package, so you can view this RFI but not act on it.'
                : r.status === 'DRAFT'
                  ? 'Waiting for the contractor to submit.'
                  : ['SUBMITTED', 'SCHEDULED', 'INSPECTED'].includes(r.status)
                    ? 'Waiting for the engineer.'
                    : r.status === 'REJECTED'
                      ? r.revisions.some((x: any) => x.parentId === r.id)
                        ? 'Already resubmitted as a new revision.'
                        : 'Waiting for the contractor to correct the work and resubmit.'
                      : 'No further action is needed.'}
            </section>
          )}
        </aside>
      </div>
      {toast && <Toast message={toast} onDone={() => setToast(null)} />}
    </div>
  );
}
