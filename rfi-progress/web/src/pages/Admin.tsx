import { FormEvent, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../auth';
import { ErrorMsg, Loading, Modal, Toast } from '../components/ui';
import { fmtDateTime, fromIstInput, istInputValue } from '../format';
import { useLoad } from '../hooks';

const TABS = [
  ['users', 'Users'],
  ['packages', 'Packages'],
  ['layers', 'Layer order and curing'],
  ['settings', 'Rules'],
  ['clock', 'Test clock'],
] as const;

export default function Admin({ onChanged }: { onChanged: () => void }) {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'users';
  const [toast, setToast] = useState<string | null>(null);
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Administration</h1>
          <div className="sub">Users, packages, the layer order and the rules the server enforces. Every change goes into the audit trail.</div>
        </div>
      </div>
      <div className="tabs" role="tablist">
        {TABS.map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'active' : ''} onClick={() => setParams({ tab: k })}>
            {l}
          </button>
        ))}
      </div>
      {tab === 'users' && <Users notify={setToast} />}
      {tab === 'packages' && <Packages notify={(m) => { setToast(m); onChanged(); }} />}
      {tab === 'layers' && <Layers notify={setToast} />}
      {tab === 'settings' && <Settings notify={setToast} />}
      {tab === 'clock' && <Clock notify={setToast} />}
      {toast && <Toast message={toast} onDone={() => setToast(null)} />}
    </div>
  );
}

function Users({ notify }: { notify: (m: string) => void }) {
  const users = useLoad<any[]>('/users');
  const pkgs = useLoad<any[]>('/packages');
  const companies = useLoad<any[]>('/companies');
  const [edit, setEdit] = useState<any | null>(null);
  const [err, setErr] = useState<unknown>(null);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    try {
      const body = {
        username: edit.username,
        fullName: edit.fullName,
        role: edit.role,
        companyId: edit.companyId ? Number(edit.companyId) : null,
        packageIds: edit.packageIds,
        active: edit.active,
        ...(edit.password ? { password: edit.password } : {}),
      };
      if (edit.id) await api.patch(`/users/${edit.id}`, body);
      else await api.post('/users', body);
      notify(edit.id ? `${edit.username} updated` : `${edit.username} created`);
      setEdit(null);
      users.reload();
    } catch (e2) {
      setErr(e2);
    }
  };

  if (!users.data) return <Loading />;
  return (
    <section className="panel" style={{ padding: 0 }}>
      <div className="panel-head" style={{ padding: '16px 20px 0' }}>
        <h2>Users</h2>
        <button className="btn btn-primary" onClick={() => setEdit({ username: '', fullName: '', role: 'ENGINEER', packageIds: [], active: true, password: '' })}>
          Add a user
        </button>
      </div>
      <div className="table-wrap">
        <table className="t">
          <thead>
            <tr>
              <th>Name</th>
              <th>Username</th>
              <th>Role</th>
              <th>Company</th>
              <th>Packages</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {users.data.map((u) => (
              <tr key={u.id}>
                <td>{u.fullName}</td>
                <td>{u.username}</td>
                <td>{u.role.toLowerCase()}</td>
                <td>{u.companyName ?? '-'}</td>
                <td>{u.packages.join(', ') || (u.role === 'PM' || u.role === 'ADMIN' ? 'All' : '-')}</td>
                <td>{u.active ? 'Active' : 'Deactivated'}</td>
                <td>
                  <button className="btn" onClick={() => setEdit({ ...u, password: '' })}>
                    Edit
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {edit && (
        <Modal title={edit.id ? `Edit ${edit.username}` : 'Add a user'} onClose={() => setEdit(null)}>
          <form className="stack" onSubmit={save}>
            <ErrorMsg error={err} />
            <div className="form-grid">
              <label className="field">
                <span>Full name</span>
                <input value={edit.fullName} onChange={(e) => setEdit({ ...edit, fullName: e.target.value })} required />
              </label>
              <label className="field">
                <span>Username</span>
                <input value={edit.username} disabled={!!edit.id} onChange={(e) => setEdit({ ...edit, username: e.target.value })} required />
              </label>
              <label className="field">
                <span>Role</span>
                <select value={edit.role} onChange={(e) => setEdit({ ...edit, role: e.target.value })}>
                  <option value="CONTRACTOR">Contractor</option>
                  <option value="ENGINEER">Engineer</option>
                  <option value="PM">Project manager</option>
                  <option value="ADMIN">Admin</option>
                </select>
              </label>
              <label className="field">
                <span>Company</span>
                <select value={edit.companyId ?? ''} onChange={(e) => setEdit({ ...edit, companyId: e.target.value })}>
                  <option value="">None</option>
                  {(companies.data ?? []).map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>{edit.id ? 'New password (optional)' : 'Password'}</span>
                <input type="password" value={edit.password} onChange={(e) => setEdit({ ...edit, password: e.target.value })} minLength={8} required={!edit.id} />
              </label>
            </div>
            {(edit.role === 'CONTRACTOR' || edit.role === 'ENGINEER') && (
              <fieldset style={{ border: '1px solid var(--line)', borderRadius: 5 }}>
                <legend className="small">Packages</legend>
                {(pkgs.data ?? []).map((p) => (
                  <label key={p.id} className="row small" style={{ gap: 6 }}>
                    <input
                      type="checkbox"
                      checked={edit.packageIds.includes(p.id)}
                      onChange={(e) =>
                        setEdit({ ...edit, packageIds: e.target.checked ? [...edit.packageIds, p.id] : edit.packageIds.filter((x: number) => x !== p.id) })
                      }
                    />
                    {p.code} {p.name} <span className="muted">({p.contractorName})</span>
                  </label>
                ))}
              </fieldset>
            )}
            {edit.id && (
              <label className="row small" style={{ gap: 6 }}>
                <input type="checkbox" checked={edit.active} onChange={(e) => setEdit({ ...edit, active: e.target.checked })} /> Active (a deactivated user is signed out at once)
              </label>
            )}
            <div className="row">
              <button className="btn btn-primary">{edit.id ? 'Save changes' : 'Add user'}</button>
              <button type="button" className="btn btn-quiet" onClick={() => setEdit(null)}>
                Cancel
              </button>
            </div>
          </form>
        </Modal>
      )}
    </section>
  );
}

function Packages({ notify }: { notify: (m: string) => void }) {
  const pkgs = useLoad<any[]>('/packages');
  const companies = useLoad<any[]>('/companies');
  const [f, setF] = useState({ code: '', name: '', start: '0+000', end: '20+000', contractorCompanyId: '', back: '', ahead: '' });
  const [err, setErr] = useState<unknown>(null);
  const create = async (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    try {
      await api.post('/packages', {
        code: f.code,
        name: f.name,
        start: f.start,
        end: f.end,
        contractorCompanyId: f.contractorCompanyId ? Number(f.contractorCompanyId) : null,
        equations: f.back && f.ahead ? [{ back: f.back, ahead: f.ahead }] : [],
      });
      notify(`Package ${f.code} created`);
      setF({ code: '', name: '', start: '0+000', end: '20+000', contractorCompanyId: '', back: '', ahead: '' });
      pkgs.reload();
    } catch (e2) {
      setErr(e2);
    }
  };
  return (
    <div className="stack">
      <section className="panel" style={{ padding: 0 }}>
        <div className="table-wrap">
          <table className="t">
            <thead>
              <tr>
                <th>Code</th>
                <th>Name</th>
                <th>Chainage</th>
                <th className="num">True length</th>
                <th>Realignment</th>
                <th>Contractor</th>
                <th className="num">RFIs</th>
              </tr>
            </thead>
            <tbody>
              {(pkgs.data ?? []).map((p) => (
                <tr key={p.id}>
                  <td>
                    <b>{p.code}</b>
                  </td>
                  <td>{p.name}</td>
                  <td className="mono-num">
                    {p.startLabel} to {p.endLabel}
                  </td>
                  <td className="num">{(p.lengthM / 1000).toFixed(3)} km</td>
                  <td>{p.equations.map((e: any) => `${e.back} = ${e.ahead}`).join(', ') || '-'}</td>
                  <td>{p.contractorName ?? '-'}</td>
                  <td className="num">{p.rfiCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <form className="panel stack" onSubmit={create}>
        <h2>Add a package</h2>
        <ErrorMsg error={err} />
        <div className="form-grid">
          <label className="field">
            <span>Code</span>
            <input value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} placeholder="PKG4" required />
          </label>
          <label className="field" style={{ gridColumn: 'span 2' }}>
            <span>Name</span>
            <input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required />
          </label>
          <label className="field">
            <span>Start chainage</span>
            <input className="chainage" value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} />
          </label>
          <label className="field">
            <span>End chainage</span>
            <input className="chainage" value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} />
          </label>
          <label className="field">
            <span>Contractor</span>
            <select value={f.contractorCompanyId} onChange={(e) => setF({ ...f, contractorCompanyId: e.target.value })}>
              <option value="">Not yet awarded</option>
              {(companies.data ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Realignment at (optional)</span>
            <input className="chainage" value={f.back} onChange={(e) => setF({ ...f, back: e.target.value })} placeholder="14+600" />
            <small>Where the chainage jumps</small>
          </label>
          <label className="field">
            <span>Continues from</span>
            <input className="chainage" value={f.ahead} onChange={(e) => setF({ ...f, ahead: e.target.value })} placeholder="14+450" />
          </label>
        </div>
        <div>
          <button className="btn btn-primary">Add package</button>
        </div>
        <p className="small muted">Chainage limits and realignments are fixed once the first RFI is raised on a package, because every RFI is stored against them.</p>
      </form>
    </div>
  );
}

function Layers({ notify }: { notify: (m: string) => void }) {
  const layers = useLoad<any[]>('/layers');
  const [err, setErr] = useState<unknown>(null);
  const save = async (id: number, curingHours: number) => {
    setErr(null);
    try {
      await api.patch(`/layers/${id}`, { curingHours });
      notify('Curing time saved');
      layers.reload();
    } catch (e) {
      setErr(e);
    }
  };
  if (!layers.data) return <Loading />;
  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2>Layer order and curing time</h2>
          <div className="hint">Bottom to top. A layer can be requested on a stretch only when the layer below is approved there and its curing time has passed.</div>
        </div>
      </div>
      <ErrorMsg error={err} />
      <table className="t" style={{ maxWidth: 640 }}>
        <thead>
          <tr>
            <th>Order</th>
            <th>Layer</th>
            <th>Wait after approval before the next layer</th>
          </tr>
        </thead>
        <tbody>
          {[...layers.data].reverse().map((l) => (
            <tr key={l.id}>
              <td>{l.seq === 1 ? 'Bottom' : l.seq === layers.data!.length ? 'Top' : l.seq}</td>
              <td>
                <b>{l.code}</b> {l.name}
              </td>
              <td>
                <span className="row">
                  <input
                    type="number"
                    min={0}
                    defaultValue={l.curingHours}
                    style={{ width: 90 }}
                    aria-label={`${l.code} curing hours`}
                    onBlur={(e) => Number(e.target.value) !== l.curingHours && save(l.id, Number(e.target.value))}
                  />
                  hours
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="small muted" style={{ marginTop: 10 }}>
        The order itself can only change before any RFI exists (API: <code>POST /api/layers/order</code>).
      </p>
    </section>
  );
}

function Settings({ notify }: { notify: (m: string) => void }) {
  const s = useLoad<any>('/settings');
  const [err, setErr] = useState<unknown>(null);
  if (!s.data) return <Loading />;
  const save = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    setErr(null);
    try {
      await api.patch('/settings', {
        min_rfi_length_m: Number(fd.get('min')),
        overdue_inspection_hours: Number(fd.get('overdue')),
        stuck_after_days: Number(fd.get('stuck')),
      });
      notify('Rules saved');
      s.reload();
    } catch (e2) {
      setErr(e2);
    }
  };
  return (
    <form className="panel stack" onSubmit={save} style={{ maxWidth: 640 }}>
      <h2>Rules</h2>
      <ErrorMsg error={err} />
      <label className="field">
        <span>Minimum RFI length (metres)</span>
        <input name="min" type="number" min={0} defaultValue={s.data.min_rfi_length_m} />
        <small>A shorter RFI is allowed only when it exactly fills a shorter gap between approved stretches. 0 switches the rule off.</small>
      </label>
      <label className="field">
        <span>An RFI is overdue after (hours without inspection)</span>
        <input name="overdue" type="number" min={1} defaultValue={s.data.overdue_inspection_hours} />
      </label>
      <label className="field">
        <span>A stretch is stuck after (days with the next layer not started)</span>
        <input name="stuck" type="number" min={1} defaultValue={s.data.stuck_after_days} />
      </label>
      <div>
        <button className="btn btn-primary">Save rules</button>
      </div>
    </form>
  );
}

function Clock({ notify }: { notify: (m: string) => void }) {
  const { clock, refreshClock } = useAuth();
  const [when, setWhen] = useState(istInputValue(new Date(clock?.now ?? Date.now())));
  const [err, setErr] = useState<unknown>(null);
  const set = async (body: object) => {
    setErr(null);
    try {
      await api.post('/clock', body);
      await refreshClock();
      notify('Server time changed');
    } catch (e) {
      setErr(e);
    }
  };
  if (!clock?.enabled) return <div className="panel">The test clock is switched off on this server (ENABLE_TEST_CLOCK=false).</div>;
  return (
    <section className="panel stack" style={{ maxWidth: 640 }}>
      <h2>Test clock</h2>
      <p className="small">
        For demonstrations: move the server's time to show curing time running out, RFIs becoming overdue after 48 hours, or stretches becoming stuck
        after 30 days. Every rule and every new timestamp uses this clock.
      </p>
      <ErrorMsg error={err} />
      <p>
        Server time now: <b>{fmtDateTime(clock.now)} IST</b>
        {clock.offsetMs !== 0 && <span className="muted"> ({(clock.offsetMs / 3600_000).toFixed(1)} hours from real time)</span>}
      </p>
      <div className="row">
        <button className="btn" onClick={() => set({ addHours: 24 })}>
          Forward 24 hours
        </button>
        <button className="btn" onClick={() => set({ addHours: 72 })}>
          Forward 3 days
        </button>
        <button className="btn" onClick={() => set({ addHours: 24 * 30 })}>
          Forward 30 days
        </button>
        <button className="btn" onClick={() => set({ reset: true })}>
          Back to real time
        </button>
      </div>
      <div className="row">
        <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
        <button className="btn" onClick={() => set({ now: fromIstInput(when) })}>
          Set this time
        </button>
      </div>
    </section>
  );
}
