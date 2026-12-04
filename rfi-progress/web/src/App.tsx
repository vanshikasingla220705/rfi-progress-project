import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from './auth';
import { fmtDateTime } from './format';
import { useLoad } from './hooks';
import Admin from './pages/Admin';
import Audit from './pages/Audit';
import Login from './pages/Login';
import Overview from './pages/Overview';
import PackagePage from './pages/PackagePage';
import RfiDetail from './pages/RfiDetail';
import RfiList from './pages/RfiList';
import RfiNew from './pages/RfiNew';

const ROLE_NAME = { ADMIN: 'Admin', CONTRACTOR: 'Contractor', ENGINEER: 'Engineer', PM: 'Project manager' };

export default function App() {
  const { user, ready, signOut, clock } = useAuth();
  const packages = useLoad<any[]>(user ? '/packages' : null);
  if (!ready) return null;
  if (!user) return <Login />;

  return (
    <div className="app">
      <aside className="side">
        <NavLink to="/" className="brand" aria-label="Layerline home">
          <span className="brand-mark" aria-hidden="true">
            <span />
            <span />
            <span />
            <span />
          </span>
          <b>Layerline</b>
        </NavLink>
        <nav className="nav" aria-label="Main">
          <NavLink to="/" end>
            Overview
          </NavLink>
          <NavLink to="/rfis" end>
            RFIs
          </NavLink>
          {user.role === 'CONTRACTOR' && <NavLink to="/rfis/new">Raise an RFI</NavLink>}
          {user.role === 'ENGINEER' && <NavLink to="/rfis?inbox=1">My inspections</NavLink>}
          <div className="nav-group">Packages</div>
          {(packages.data ?? []).map((p) => (
            <NavLink key={p.id} to={`/packages/${p.id}`}>
              {p.code}
            </NavLink>
          ))}
          {(user.role === 'ADMIN' || user.role === 'PM') && (
            <>
              <div className="nav-group">Records</div>
              <NavLink to="/audit">Audit trail</NavLink>
            </>
          )}
          {user.role === 'ADMIN' && <NavLink to="/admin">Administration</NavLink>}
        </nav>
        <div className="side-foot">
          <div className="who">{user.fullName}</div>
          <div>
            {ROLE_NAME[user.role]}
            {user.companyName ? `, ${user.companyName}` : ''}
          </div>
          <button className="btn btn-quiet" onClick={signOut}>
            Sign out
          </button>
        </div>
      </aside>
      <main className="main">
        {clock?.enabled && clock.offsetMs !== 0 && (
          <div className="clockbar" role="status">
            <b>Test clock is on.</b> Server time is {fmtDateTime(clock.now)} IST.
            {user.role === 'ADMIN' && <NavLink to="/admin?tab=clock">Change</NavLink>}
          </div>
        )}
        <Routes>
          <Route path="/" element={<Overview />} />
          <Route path="/rfis" element={<RfiList />} />
          <Route path="/rfis/new" element={user.role === 'CONTRACTOR' ? <RfiNew /> : <Navigate to="/rfis" />} />
          <Route path="/rfis/:id" element={<RfiDetail />} />
          <Route path="/packages/:id" element={<PackagePage />} />
          <Route path="/audit" element={<Audit />} />
          <Route path="/admin" element={<Admin onChanged={packages.reload} />} />
          <Route path="*" element={<Navigate to="/" />} />
        </Routes>
      </main>
    </div>
  );
}
