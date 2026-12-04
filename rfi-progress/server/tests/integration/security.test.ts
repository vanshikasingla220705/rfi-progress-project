import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../../src/db';
import { app, approved, as, freshDb, raise, resetTokens } from './helpers';

let pkg1Rfi: number;
beforeAll(async () => {
  await freshDb();
  resetTokens();
  const a = await approved(1, 'EMB', '0+000', '1+000');
  pkg1Rfi = a.id;
});

describe('authentication', () => {
  it('needs a signed-in user', async () => {
    expect((await request(app).get('/api/rfis')).status).toBe(401);
    expect((await request(app).get('/api/rfis').set('Authorization', 'Bearer forged.token.here')).status).toBe(401);
  });
  it('wrong password is refused with a generic message', async () => {
    const r = await request(app).post('/api/auth/login').send({ username: 'c1', password: 'nope' });
    expect(r.status).toBe(401);
    expect(r.body.error.message).toBe('Wrong username or password');
    const r2 = await request(app).post('/api/auth/login').send({ username: 'nobody', password: 'nope' });
    expect(r2.body.error.message).toBe('Wrong username or password');
  });
  it('sets an httpOnly session cookie', async () => {
    const r = await request(app).post('/api/auth/login').send({ username: 'c1', password: 'Secret@123' });
    expect(r.headers['set-cookie'][0]).toMatch(/rfi_session=.*HttpOnly.*SameSite=Lax/i);
  });
  it('a deactivated user is locked out at once', async () => {
    const t = (await request(app).post('/api/auth/login').send({ username: 'c2', password: 'Secret@123' })).body.token;
    await pool.query(`UPDATE app_user SET active = false WHERE username = 'c2'`);
    expect((await request(app).get('/api/rfis').set('Authorization', `Bearer ${t}`)).status).toBe(401);
    await pool.query(`UPDATE app_user SET active = true WHERE username = 'c2'`);
  });
  it('state-changing calls must be JSON (CSRF protection)', async () => {
    const t = (await request(app).post('/api/auth/login').send({ username: 'c1', password: 'Secret@123' })).body.token;
    const r = await request(app).post('/api/rfis').set('Authorization', `Bearer ${t}`).type('form').send('packageId=1&layer=SG');
    expect(r.status).toBe(415);
  });
});

describe('package access', () => {
  it("a contractor never sees another company's package or RFIs", async () => {
    expect((await as('c2').get(`/api/rfis/${pkg1Rfi}`)).status).toBe(404);
    expect((await as('c2').get('/api/rfis')).body.every((r: any) => r.packageCode === 'PKG2')).toBe(true);
    expect((await as('c2').get('/api/packages/1/strip')).status).toBe(404);
    expect((await as('c2').get('/api/packages')).body.map((p: any) => p.code)).toEqual(['PKG2']);
    expect((await raise('c2', 1, 'EMB', '5+000', '5+500')).status).toBe(404);
  });
  it('an engineer cannot act on a package they are not assigned to', async () => {
    const r = await raise('c1', 1, 'EMB', '1+000', '1+500');
    expect((await as('eng3').post(`/api/rfis/${r.body.id}/actions/schedule`, { inspectionPlannedAt: new Date().toISOString() })).status).toBe(404);
  });
  it('only admin manages users; only PM/admin load plans; only engineers revoke', async () => {
    expect((await as('c1').get('/api/users')).status).toBe(403);
    expect((await as('pm').get('/api/users')).status).toBe(403);
    expect((await as('admin').get('/api/users')).status).toBe(200);
    expect((await as('c1').post('/api/packages/1/plan', { csv: 'month,layer,planned_km' })).status).toBe(403);
    expect((await as('c1').post('/api/packages/1/revocations', { layer: 'EMB', from: '0+000', to: '0+100', reason: 'test' })).status).toBe(403);
    expect((await as('eng1').patch('/api/settings', { min_rfi_length_m: 0 })).status).toBe(403);
    expect((await as('eng1').post('/api/clock', { addHours: 5 })).status).toBe(403);
  });
  it('SQL injection in filters is harmless', async () => {
    const r = await as('pm').get(`/api/rfis?q=${encodeURIComponent("'; DROP TABLE rfi; --")}`);
    expect(r.status).toBe(200);
    expect((await pool.query(`SELECT COUNT(*)::int AS n FROM rfi`)).rows[0].n).toBeGreaterThan(0);
  });
});

describe('audit trail', () => {
  it('records who, what, old value, new value and when for every change', async () => {
    const h = (await as('pm').get(`/api/rfis/${pkg1Rfi}`)).body.history;
    const actions = h.map((x: any) => x.action);
    expect(actions).toEqual(['rfi.create_and_submit', 'rfi.create_and_submit', 'rfi.schedule', 'rfi.inspect', 'rfi.approve']);
    const approve = h[h.length - 1];
    expect(approve.username).toBe('eng1');
    expect(approve.old_values.status).toBe('INSPECTED');
    expect(approve.new_values.status).toBe('APPROVED');
    expect(approve.at).toBeTruthy();
    // the approval also wrote an audited approved_stretch row
    const st = await as('admin').get('/api/audit?entity=approved_stretch');
    expect(st.body[0]).toMatchObject({ username: 'eng1', action: 'rfi.approve', op: 'INSERT' });
  });
  it('nobody can edit or delete the audit trail, not even the database owner', async () => {
    await expect(pool.query(`UPDATE audit_log SET username = 'someone' WHERE id = 1`)).rejects.toThrow(/append-only/);
    await expect(pool.query(`DELETE FROM audit_log WHERE id = 1`)).rejects.toThrow(/append-only/);
    await expect(pool.query(`TRUNCATE audit_log`)).rejects.toThrow(/append-only/);
  });
  it('passwords never appear in the audit trail', async () => {
    await as('admin').patch('/api/users/6', { password: 'NewSecret@456' });
    const rows = (await pool.query(`SELECT old_values, new_values FROM audit_log WHERE entity = 'app_user'`)).rows;
    expect(JSON.stringify(rows)).not.toMatch(/\$2[aby]\$/);
    expect(rows[rows.length - 1].new_values).toEqual({ password: '(changed)' });
  });
});
