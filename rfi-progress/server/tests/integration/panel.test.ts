/**
 * The exact scenario the panel will run:
 *  GSB is approved on 10+000 to 10+500 and on 10+700 to 11+000.
 *  1. Raise a WMM RFI for 10+000 to 11+000: refused, naming 10+500 to 10+700.
 *  2. Raise WMM for 10+000 to 10+500 and approve only 10+000 to 10+300: WMM km done = 0.3.
 *  3. Approve one RFI from two browsers at the same moment: only one succeeds.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../../src/db';
import { approved, as, freshDb, layerKm, raise, resetTokens, toInspected } from './helpers';

beforeAll(async () => {
  await freshDb();
  resetTokens();
  await approved(1, 'EMB', '9+000', '12+000');
  await approved(1, 'SG', '9+000', '12+000');
  await approved(1, 'GSB', '10+000', '10+500');
  await approved(1, 'GSB', '10+700', '11+000');
});

describe('panel scenario', () => {
  it('step 1: WMM 10+000 to 11+000 is refused and names 10+500 to 10+700', async () => {
    const res = await raise('c1', 1, 'WMM', '10+000', '11+000');
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('LAYER_BELOW_NOT_APPROVED');
    expect(res.body.error.message).toBe('WMM RFI cannot be raised: GSB not approved on 10+500 to 10+700');
    expect(res.body.error.details.violations[0].stretches).toEqual([{ from: 10500, to: 10700, label: '10+500 to 10+700' }]);
    // Nothing was created
    const { rows } = await pool.query(`SELECT COUNT(*)::int AS n FROM rfi r JOIN layer l ON l.id = r.layer_id WHERE l.code = 'WMM'`);
    expect(rows[0].n).toBe(0);
  });

  it('step 2: WMM 10+000 to 10+500 approved only on 10+000 to 10+300 gives 0.3 km', async () => {
    const r = await raise('c1', 1, 'WMM', '10+000', '10+500');
    expect(r.status).toBe(201);
    expect(r.body.number).toBe('PKG1/WMM/0001');
    const i = await toInspected('eng1', r.body.id);
    const p = await as('eng1').post(`/api/rfis/${r.body.id}/actions/partly-approve`, {
      version: i.version,
      approvedFrom: '10+000',
      approvedTo: '10+300',
      remarks: 'Levels out of tolerance beyond 10+300',
    });
    expect(p.status).toBe(200);
    expect(p.body.status).toBe('PARTLY_APPROVED');
    expect(p.body.approvedRangeLabel).toBe('10+000 to 10+300');
    expect(await layerKm('pm', 1, 'WMM')).toBe(0.3);

    // The rejected part became a new revision of the same number, waiting for the contractor.
    const rev = p.body.revisions.find((x: any) => x.revision === 1);
    expect(rev).toMatchObject({ number: 'PKG1/WMM/0001/R1', status: 'DRAFT', fromLabel: '10+300', toLabel: '10+500', isCorrection: true });
  });

  it('step 3: two engineers approve the same RFI at the same moment - exactly one succeeds', async () => {
    const r = await raise('c1', 1, 'SG', '12+000', '12+300');
    // SG needs EMB below: EMB is approved to 12+000 only, so raise EMB first.
    expect(r.status).toBe(422);
    await approved(1, 'EMB', '12+000', '12+500');
    const r2 = await raise('c1', 1, 'SG', '12+000', '12+300');
    expect(r2.status).toBe(201);
    const i = await toInspected('eng1', r2.body.id);

    // Both browsers loaded the RFI at the same version and click Approve together.
    const [a, b] = await Promise.all([
      as('eng1').post(`/api/rfis/${r2.body.id}/actions/approve`, { version: i.version }),
      as('eng2').post(`/api/rfis/${r2.body.id}/actions/approve`, { version: i.version }),
    ]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([200, 409]);
    const loser = a.status === 409 ? a : b;
    const winnerName = a.status === 200 ? 'User eng1' : 'User eng2';
    expect(loser.body.error.code).toBe('STALE');
    expect(loser.body.error.message).toContain(`${winnerName} approved this RFI at`);
    expect(loser.body.error.message).toContain('Your action was not applied');

    // Exactly one approval was recorded.
    const { rows } = await pool.query(`SELECT COUNT(*)::int AS n FROM approved_stretch WHERE rfi_id = $1`, [r2.body.id]);
    expect(rows[0].n).toBe(1);
  });

  it('step 3 without a version: the second click still fails with a clear message', async () => {
    const r = await raise('c1', 1, 'SG', '12+300', '12+500');
    await toInspected('eng1', r.body.id);
    const [a, b] = await Promise.all([
      as('eng1').post(`/api/rfis/${r.body.id}/actions/approve`, {}),
      as('eng2').post(`/api/rfis/${r.body.id}/actions/approve`, {}),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const loser = a.status === 409 ? a : b;
    expect(loser.body.error.message).toMatch(/approved this RFI at .* Your action was not applied/);
  });

  it('ten concurrent approvals: one winner', async () => {
    const r = await raise('c1', 1, 'GSB', '11+000', '11+400');
    const i = await toInspected('eng2', r.body.id);
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, k) => as(k % 2 ? 'eng1' : 'eng2').post(`/api/rfis/${r.body.id}/actions/approve`, { version: i.version })),
    );
    expect(results.filter((x) => x.status === 200)).toHaveLength(1);
    expect(results.filter((x) => x.status === 409)).toHaveLength(9);
  });

  it('concurrent overlapping submissions: only one RFI holds the stretch', async () => {
    const results = await Promise.all([
      raise('c1', 1, 'DBM', '10+300', '10+500'), // WMM is not approved there: refused
      raise('c1', 1, 'EMB', '14+000', '14+500'),
      raise('c1', 1, 'EMB', '14+200', '14+700'),
      raise('c1', 1, 'EMB', '14+400', '14+900'),
    ]);
    expect(results[0].status).toBe(422);
    const ok = results.slice(1).filter((r) => r.status === 201);
    expect(ok).toHaveLength(1);
    for (const r of results.slice(1).filter((x) => x.status !== 201)) {
      expect(r.status).toBe(422);
      expect(r.body.error.code).toBe('OVERLAP');
    }
  });
});
