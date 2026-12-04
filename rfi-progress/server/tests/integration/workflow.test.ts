import { beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../../src/db';
import { approved, as, freshDb, raise, resetTokens, toInspected } from './helpers';

beforeAll(async () => {
  await freshDb();
  resetTokens();
  await approved(1, 'EMB', '0+000', '5+000');
});

describe('state machine on the server', () => {
  it('only the listed transitions, only by the right role, whatever the client sends', async () => {
    const r = await as('c1').post('/api/rfis', { packageId: 1, layer: 'SG', from: '0+000', to: '0+500' });
    expect(r.status).toBe(201);
    expect(r.body.status).toBe('DRAFT');
    const id = r.body.id;

    // Engineer cannot submit a contractor's draft; contractor cannot approve.
    let x = await as('eng1').post(`/api/rfis/${id}/actions/submit`);
    expect(x.status).toBe(403);
    expect(x.body.error.message).toMatch(/Only a contractor can submit/);
    x = await as('c1').post(`/api/rfis/${id}/actions/approve`);
    expect(x.status).toBe(403);

    // Draft -> Approved directly is refused with the reason.
    x = await as('eng1').post(`/api/rfis/${id}/actions/approve`);
    expect(x.status).toBe(409);
    expect(x.body.error.message).toBe('Cannot approve an RFI that is Draft. This is only possible when it is Inspected.');

    x = await as('c1').post(`/api/rfis/${id}/actions/submit`);
    expect(x.body.status).toBe('SUBMITTED');
    // Submitted -> Inspected (skipping Scheduled) is refused.
    x = await as('eng1').post(`/api/rfis/${id}/actions/inspect`, { notes: 'x' });
    expect(x.status).toBe(409);
    // Unknown action
    x = await as('eng1').post(`/api/rfis/${id}/actions/teleport`);
    expect(x.status).toBe(400);
    // PM and admin can read but not act
    expect((await as('pm').get(`/api/rfis/${id}`)).status).toBe(200);
    expect((await as('pm').post(`/api/rfis/${id}/actions/schedule`, { inspectionPlannedAt: new Date().toISOString() })).status).toBe(403);
  });

  it('decisions need their details', async () => {
    const r = await raise('c1', 1, 'SG', '0+500', '1+000');
    const i = await toInspected('eng1', r.body.id);
    let x = await as('eng1').post(`/api/rfis/${r.body.id}/actions/reject`, { version: i.version });
    expect(x.status).toBe(400);
    expect(x.body.error.message).toMatch(/reason for rejection/);
    x = await as('eng1').post(`/api/rfis/${r.body.id}/actions/partly-approve`, { version: i.version, remarks: 'x', approvedFrom: '0+400', approvedTo: '0+700' });
    expect(x.status).toBe(400);
    expect(x.body.error.message).toMatch(/inside the RFI range 0\+500 to 1\+000/);
    x = await as('eng1').post(`/api/rfis/${r.body.id}/actions/partly-approve`, { version: i.version, remarks: 'x', approvedFrom: '0+500', approvedTo: '1+000' });
    expect(x.body.error.message).toMatch(/use Approve instead/);
  });

  it('a rejected RFI is resubmitted as a revision of the same number', async () => {
    const r = await raise('c1', 1, 'SG', '1+000', '1+500');
    const i = await toInspected('eng1', r.body.id);
    const rej = await as('eng1').post(`/api/rfis/${r.body.id}/actions/reject`, { version: i.version, remarks: 'Density low' });
    expect(rej.body.status).toBe('REJECTED');
    expect(rej.body.actions).toEqual([]);
    const c1view = await as('c1').get(`/api/rfis/${r.body.id}`);
    expect(c1view.body.actions).toEqual(['resubmit']);

    const re = await as('c1').post(`/api/rfis/${r.body.id}/actions/resubmit`, { version: c1view.body.version });
    expect(re.status).toBe(200);
    expect(re.body.number).toBe(`${r.body.number}/R1`);
    expect(re.body.status).toBe('SUBMITTED');
    expect(re.body.parentId).toBe(r.body.id);

    // Cannot resubmit the same rejection twice
    const again = await as('c1').post(`/api/rfis/${r.body.id}/actions/resubmit`);
    expect(again.status).toBe(409);
    expect(again.body.error.message).toMatch(/already resubmitted as .*\/R1/);

    // R1 rejected again -> R2
    const i2 = await toInspected('eng2', re.body.id);
    await as('eng2').post(`/api/rfis/${re.body.id}/actions/reject`, { version: i2.version, remarks: 'Still low' });
    const r2 = await as('c1').post(`/api/rfis/${re.body.id}/actions/resubmit`);
    expect(r2.body.number).toBe(`${r.body.number}/R2`);
    expect(r2.body.revisions.map((x: any) => x.revision)).toEqual([0, 1, 2]);
  });

  it('partial approval in the middle creates two corrections; they can be submitted and approved', async () => {
    const r = await raise('c1', 1, 'SG', '2+000', '3+000');
    const i = await toInspected('eng1', r.body.id);
    const p = await as('eng1').post(`/api/rfis/${r.body.id}/actions/partly-approve`, {
      version: i.version,
      approvedFrom: '2+200',
      approvedTo: '2+700',
      remarks: 'Edges not compacted',
    });
    expect(p.status).toBe(200);
    const corr = p.body.revisions.filter((x: any) => x.isCorrection);
    expect(corr.map((c: any) => [c.number, c.fromLabel, c.toLabel, c.status])).toEqual([
      [`${r.body.number}/R1`, '2+000', '2+200', 'DRAFT'],
      [`${r.body.number}/R2`, '2+700', '3+000', 'DRAFT'],
    ]);
    // Corrections cannot change their range or be deleted
    const edit = await as('c1').patch(`/api/rfis/${corr[0].id}`, { from: '1+900' });
    expect(edit.status).toBe(409);
    expect((await as('c1').del(`/api/rfis/${corr[0].id}`)).status).toBe(409);
    // Submit and approve one correction: SG then covers 2+000 to 2+700
    const s = await as('c1').post(`/api/rfis/${corr[0].id}/actions/submit`);
    expect(s.status).toBe(200);
    const i2 = await toInspected('eng1', corr[0].id);
    await as('eng1').post(`/api/rfis/${corr[0].id}/actions/approve`, { version: i2.version });
    const strip = await as('pm').get('/api/packages/1/strip');
    const sg = strip.body.layers.find((l: any) => l.code === 'SG').segments.filter((x: any) => x.from >= 2000 && x.to <= 3000);
    expect(sg.map((x: any) => [x.status, x.label])).toEqual([
      ['APPROVED', '2+000 to 2+700'],
      ['REJECTED', '2+700 to 3+000'],
    ]);
  });

  it('drafts can be edited and deleted by the contractor only', async () => {
    const r = await as('c1').post('/api/rfis', { packageId: 1, layer: 'SG', from: '4+000', to: '4+200' });
    const e = await as('c1').patch(`/api/rfis/${r.body.id}`, { to: '4+500', version: r.body.version, description: 'longer' });
    expect(e.body.toLabel).toBe('4+500');
    const stale = await as('c1').patch(`/api/rfis/${r.body.id}`, { to: '4+600', version: r.body.version });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('STALE');
    expect((await as('eng1').del(`/api/rfis/${r.body.id}`)).status).toBe(403);
    expect((await as('c1').del(`/api/rfis/${r.body.id}`)).status).toBe(204);
    expect((await as('c1').get(`/api/rfis/${r.body.id}`)).status).toBe(404);
  });

  it('approval re-checks the layer below and no duplicate approval can exist', async () => {
    // DB-level guard: two active approvals of one layer can never overlap.
    const { rows } = await pool.query(`SELECT id, rfi_id FROM approved_stretch WHERE layer_id = 1 LIMIT 1`);
    await expect(
      pool.query(`INSERT INTO approved_stretch (package_id, layer_id, rfi_id, from_m, to_m, approved_at, approved_by) VALUES (1,1,$1,100,200,now(),1)`, [rows[0].rfi_id]),
    ).rejects.toThrow(/conflicting key value violates exclusion constraint/);
  });

  it('chainage input errors are readable', async () => {
    let r = await raise('c1', 1, 'SG', '4+00', '4+500');
    expect(r.status).toBe(400);
    expect(r.body.error.message).toMatch(/three digits/);
    r = await raise('c1', 1, 'SG', '4+500', '4+000');
    expect(r.body.error.message).toMatch(/must be after/);
    r = await raise('c1', 1, 'SG', '19+800', '21+000');
    expect(r.body.error.message).toMatch(/does not exist in this package/);
  });
});
