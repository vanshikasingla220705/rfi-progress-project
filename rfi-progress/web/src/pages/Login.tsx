import { FormEvent, useState } from 'react';
import { useAuth } from '../auth';
import { ErrorMsg } from '../components/ui';

const DEMO = [
  { u: 'contractor1', who: 'Vikram Sharma', role: 'Contractor, PKG1' },
  { u: 'eng1', who: 'Er. Priya Nair', role: 'Engineer, PKG1' },
  { u: 'eng2', who: 'Er. Arjun Mehta', role: 'Engineer, PKG1 and PKG2' },
  { u: 'pm', who: 'Rakesh Iyer', role: 'Project manager' },
  { u: 'contractor2', who: 'Neha Kulkarni', role: 'Contractor, PKG2' },
  { u: 'eng4', who: 'Er. Rahul Desai', role: 'Engineer, PKG3' },
  { u: 'contractor3', who: 'Imran Shaikh', role: 'Contractor, PKG3' },
  { u: 'admin', who: 'Asha Verma', role: 'Admin' },
];

const BANDS: [string, string][] = [
  ['BC', '#3a4247'],
  ['DBM', '#52595e'],
  ['WMM', '#767c80'],
  ['GSB', '#a59e8c'],
  ['SG', '#b59a72'],
  ['EMB', '#8a7356'],
];

export default function Login() {
  const { signIn } = useAuth();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e?: FormEvent, u = username, p = password) => {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await signIn(u, p);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login">
      <section className="login-art">
        <div className="row" style={{ gap: 10 }}>
          <span className="brand-mark" aria-hidden="true">
            <span />
            <span />
            <span />
            <span />
          </span>
          <b style={{ color: '#fff' }}>Layerline</b>
        </div>
        <div>
          <h1>Progress you can trace back to an approved RFI.</h1>
          <div className="section-art" aria-hidden="true">
            {BANDS.map(([code, c], i) => (
              <div key={code}>
                <span className="code">{code}</span>
                <span className="band" style={{ background: c, marginRight: `${i * 4}%`, borderTop: i === 0 ? '3px solid #f2b705' : undefined }} />
              </div>
            ))}
          </div>
          <p>
            Contractors raise inspection requests by layer and chainage. Engineers inspect and decide. Every kilometre on the dashboard
            comes from an approval, and each layer is built only on an approved layer below it.
          </p>
        </div>
        <p className="small">Road project RFI workflow and layer-wise progress monitoring.</p>
      </section>
      <section className="login-form">
        <form onSubmit={submit}>
          <h2 style={{ marginBottom: 16 }}>Sign in</h2>
          <ErrorMsg error={error} />
          <div className="stack">
            <label className="field">
              <span>Username</span>
              <input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoFocus required />
            </label>
            <label className="field">
              <span>Password</span>
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
            </label>
            <button className="btn btn-primary" disabled={busy} style={{ width: '100%', justifyContent: 'center', padding: '10px' }}>
              {busy ? 'Signing in…' : 'Sign in'}
            </button>
          </div>
          <div style={{ marginTop: 28 }}>
            <h3>Sample users</h3>
            <p className="small muted">Every sample user has the password Demo@123. Pick one to sign in as them.</p>
            <div className="demo-users">
              {DEMO.map((d) => (
                <button type="button" key={d.u} className="btn" onClick={() => submit(undefined, d.u, 'Demo@123')} disabled={busy}>
                  {d.who}
                  <small>{d.role}</small>
                </button>
              ))}
            </div>
          </div>
        </form>
      </section>
    </div>
  );
}
