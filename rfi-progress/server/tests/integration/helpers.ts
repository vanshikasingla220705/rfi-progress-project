import request from 'supertest';
import { createApp } from '../../src/app';
import { clock } from '../../src/clock';
import { pool } from '../../src/db';
import { migrate, resetSchema } from '../../src/migrate';
import { hashPassword } from '../../src/services/authService';
import { clearPackageCache } from '../../src/services/rfiService';

export const app = createApp();

/**
 * A fresh database for each test file:
 *   PKG1 0+000-20+000 (Alpha Infra) - engineers eng1, eng2; contractor c1
 *   PKG2 0+000-20+000 with an equation 14+600 -> 14+450 (Beta Roads) - engineer eng3; contractor c2
 * All layers have no curing time unless a test sets one.
 */
export async function freshDb(): Promise<void> {
  clock.reset();
  clearPackageCache();
  await resetSchema();
  await migrate();
  const hash = await hashPassword('Secret@123');
  const q = (sql: string, p: unknown[] = []) => pool.query(sql, p);
  await q(`INSERT INTO company (name) VALUES ('Alpha Infra'), ('Beta Roads')`);
  const layers = ['EMB', 'SG', 'GSB', 'WMM', 'DBM', 'BC'];
  for (const [i, c] of layers.entries()) await q(`INSERT INTO layer (code, name, seq, curing_hours) VALUES ($1,$1,$2,0)`, [c, i + 1]);
  await q(`INSERT INTO package (code, name, start_m, end_m, contractor_company_id) VALUES ('PKG1','One',0,20000,1), ('PKG2','Two',0,20000,2)`);
  await q(`INSERT INTO chainage_equation (package_id, back_m, ahead_m) VALUES (2, 14600, 14450)`);
  const users: [string, string, number | null, number[]][] = [
    ['admin', 'ADMIN', null, []],
    ['pm', 'PM', null, []],
    ['eng1', 'ENGINEER', null, [1]],
    ['eng2', 'ENGINEER', null, [1]],
    ['eng3', 'ENGINEER', null, [2]],
    ['c1', 'CONTRACTOR', 1, [1]],
    ['c2', 'CONTRACTOR', 2, [2]],
  ];
  for (const [u, role, company, pkgs] of users) {
    const id = (await q(`INSERT INTO app_user (username, full_name, role, company_id, password_hash) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [
      u,
      `User ${u}`,
      role,
      company,
      hash,
    ])).rows[0].id;
    for (const p of pkgs) await q(`INSERT INTO user_package (user_id, package_id) VALUES ($1,$2)`, [id, p]);
  }
  await q(`INSERT INTO setting (key, value) VALUES ('min_rfi_length_m','100'), ('overdue_inspection_hours','48'), ('stuck_after_days','30')`);
}

const tokens = new Map<string, string>();
export async function login(username: string): Promise<string> {
  const res = await request(app).post('/api/auth/login').send({ username, password: 'Secret@123' });
  if (res.status !== 200) throw new Error(`login ${username}: ${res.status} ${JSON.stringify(res.body)}`);
  tokens.set(username, res.body.token);
  return res.body.token;
}

export function as(username: string) {
  const auth = async () => `Bearer ${tokens.get(username) ?? (await login(username))}`;
  return {
    get: async (url: string) => request(app).get(url).set('Authorization', await auth()),
    post: async (url: string, body: object = {}) => request(app).post(url).set('Authorization', await auth()).send(body),
    patch: async (url: string, body: object = {}) => request(app).patch(url).set('Authorization', await auth()).send(body),
    del: async (url: string) => request(app).delete(url).set('Authorization', await auth()),
  };
}

export function resetTokens() {
  tokens.clear();
}

export async function raise(contractor: string, packageId: number, layer: string, from: string, to: string) {
  return as(contractor).post('/api/rfis', { packageId, layer, from, to, description: 'test', submit: true });
}

/** Schedule and inspect an RFI; returns the RFI body (status INSPECTED). */
export async function toInspected(engineer: string, id: number) {
  let r = await as(engineer).post(`/api/rfis/${id}/actions/schedule`, { inspectionPlannedAt: new Date().toISOString() });
  if (r.status !== 200) throw new Error(`schedule: ${JSON.stringify(r.body)}`);
  r = await as(engineer).post(`/api/rfis/${id}/actions/inspect`, { version: r.body.version, notes: 'checked' });
  if (r.status !== 200) throw new Error(`inspect: ${JSON.stringify(r.body)}`);
  return r.body;
}

/** Raise, inspect and approve: the layer becomes approved on that range. */
export async function approved(packageId: number, layer: string, from: string, to: string, contractor = 'c1', engineer = 'eng1') {
  const r = await raise(contractor, packageId, layer, from, to);
  if (r.status !== 201) throw new Error(`raise ${layer} ${from}-${to}: ${JSON.stringify(r.body)}`);
  const i = await toInspected(engineer, r.body.id);
  const a = await as(engineer).post(`/api/rfis/${r.body.id}/actions/approve`, { version: i.version });
  if (a.status !== 200) throw new Error(`approve: ${JSON.stringify(a.body)}`);
  return a.body;
}

export async function layerKm(user: string, packageId: number, code: string): Promise<number> {
  const res = await as(user).get(`/api/packages/${packageId}/progress`);
  return res.body.layers.find((l: any) => l.code === code).doneKm;
}
