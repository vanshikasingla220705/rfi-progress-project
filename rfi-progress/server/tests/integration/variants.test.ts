import { beforeEach, describe, expect, it } from 'vitest';
import { clock } from '../../src/clock';
import { pool } from '../../src/db';
import { approved, as, freshDb, layerKm, raise, resetTokens, toInspected } from './helpers';

beforeEach(async () => {
  await freshDb();
  resetTokens();
});

describe('Variant A: curing time stored in a table', () => {
  it('the next layer can be requested only after the waiting time', async () => {
    await pool.query(`UPDATE layer SET curing_hours = 24 WHERE code = 'GSB'`);
    await approved(1, 'EMB', '0+000', '1+000');
    await approved(1, 'SG', '0+000', '1+000');
    await approved(1, 'GSB', '0+000', '1+000');
    let r = await raise('c1', 1, 'WMM', '0+000', '0+500');
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('CURING');
    expect(r.body.error.message).toMatch(/GSB is still curing on 0\+000 to 0\+500 \(needs 24 h after approval; ready at/);

    clock.setOffset(23 * 3600_000);
    expect((await raise('c1', 1, 'WMM', '0+000', '0+500')).status).toBe(422);
    clock.setOffset(24 * 3600_000 + 60_000);
    r = await raise('c1', 1, 'WMM', '0+000', '0+500');
    expect(r.status).toBe(201);
    clock.reset();
  });
  it('an admin changes waiting times in the layer table', async () => {
    const layers = (await as('admin').get('/api/layers')).body;
    const dbm = layers.find((l: any) => l.code === 'DBM');
    const r = await as('admin').patch(`/api/layers/${dbm.id}`, { curingHours: 72 });
    expect(r.body.find((l: any) => l.code === 'DBM').curingHours).toBe(72);
  });
});

describe('Variant B: revoked approval', () => {
  it('flags every upper-layer RFI on the stretch as at risk, and progress drops to match', async () => {
    await approved(1, 'EMB', '0+000', '2+000');
    await approved(1, 'SG', '0+000', '2+000');
    const gsb = await approved(1, 'GSB', '0+000', '2+000');
    const wmm = await approved(1, 'WMM', '0+000', '1+000');
    const dbm = await approved(1, 'DBM', '0+000', '0+800');
    const openWmm = await raise('c1', 1, 'WMM', '1+000', '1+500');
    expect(await layerKm('pm', 1, 'WMM')).toBe(1);

    const rv = await as('eng1').post('/api/packages/1/revocations', {
      layer: 'GSB',
      from: '0+400',
      to: '1+200',
      reason: 'FDD 94% < 98% required',
      labReference: 'LAB/118',
    });
    expect(rv.status).toBe(201);
    expect(rv.body.revoked).toEqual(['0+400 to 1+200']);
    expect(rv.body.revokedRfis).toEqual([gsb.number]);
    expect(rv.body.atRisk.map((x: any) => x.number).sort()).toEqual([wmm.number, dbm.number, openWmm.body.number].sort());

    const w = (await as('pm').get(`/api/rfis/${wmm.id}`)).body;
    expect(w.atRisk).toBe(true);
    expect(w.atRiskReason).toBe('GSB approval revoked on 0+400 to 1+000');

    // Progress: GSB loses 0.8 km; WMM and DBM lose what sits on the revoked stretch.
    expect(await layerKm('pm', 1, 'GSB')).toBe(1.2);
    expect(await layerKm('pm', 1, 'WMM')).toBe(0.4);
    expect(await layerKm('pm', 1, 'DBM')).toBe(0.4);
    const prog = (await as('pm').get('/api/packages/1/progress')).body.layers;
    expect(prog.find((l: any) => l.code === 'WMM').atRiskKm).toBe(0.6);

    // The open WMM RFI cannot now be approved
    const i = await toInspected('eng1', openWmm.body.id);
    const ap = await as('eng1').post(`/api/rfis/${openWmm.body.id}/actions/approve`, { version: i.version });
    expect(ap.status).toBe(422);
    expect(ap.body.error.message).toMatch(/GSB not approved on 1\+000 to 1\+200/);

    // Fix the GSB: raise and approve it again -> flags clear, progress comes back
    await approved(1, 'GSB', '0+400', '1+200');
    expect((await as('pm').get(`/api/rfis/${wmm.id}`)).body.atRisk).toBe(false);
    expect(await layerKm('pm', 1, 'WMM')).toBe(1);
    expect(await layerKm('pm', 1, 'DBM')).toBe(0.8);
    // "As on" a past date uses the approval history: yesterday none of this work existed yet
    const yesterday = new Date(Date.now() - 86400_000).toISOString();
    expect((await as('pm').get(`/api/packages/1/progress?asOf=${yesterday}`)).body.layers.find((l: any) => l.code === 'GSB').doneKm).toBe(0);
  });
  it('refuses to revoke where nothing is approved', async () => {
    await approved(1, 'EMB', '0+000', '1+000');
    const r = await as('eng1').post('/api/packages/1/revocations', { layer: 'SG', from: '0+000', to: '0+500', reason: 'test fail' });
    expect(r.status).toBe(422);
    expect(r.body.error.message).toMatch(/SG is not approved anywhere on 0\+000 to 0\+500/);
  });
});

describe('Variant C: realignment at 14+600 -> 14+450 (PKG2)', () => {
  it('lengths, overlaps and the strip view stay correct', async () => {
    await approved(2, 'EMB', '14+000', "14+600'", 'c2', 'eng3');
    // 14+000 -> 14+600 is 600 m, then 14+450' -> 14+600' is another 150 m
    expect(await layerKm('pm', 2, 'EMB')).toBe(0.75);

    // Same labels on the second occurrence are a different place: no overlap
    await approved(2, 'SG', '14+400', '14+600', 'c2', 'eng3');
    const second = await raise('c2', 2, 'SG', "14+450'", "14+600'");
    expect(second.status).toBe(201);
    expect(second.body.lengthM).toBe(150);
    // A range across the jump has its true length
    const across = await raise('c2', 2, 'SG', '14+000', '14+400');
    expect(across.status).toBe(201);
    const crossing = await raise('c2', 2, 'GSB', '14+400', "14+500'");
    expect(crossing.status).toBe(422); // SG not approved on 14+600 (=14+450') to 14+500'
    expect(crossing.body.error.message).toBe("GSB RFI cannot be raised: SG not approved on 14+600 to 14+500'");

    const strip = (await as('pm').get('/api/packages/2/strip')).body;
    expect(strip.package.lengthM).toBe(20150);
    expect(strip.package.equations).toEqual([{ pos: 14600, back: '14+600', ahead: '14+450' }]);
    const emb = strip.layers.find((l: any) => l.code === 'EMB').segments.find((s: any) => s.status === 'APPROVED');
    expect(emb.label).toBe("14+000 to 14+600'");
    expect(emb.to - emb.from).toBe(750);
  });
  it('labels after the repeated stretch keep working', async () => {
    const r = await raise('c2', 2, 'EMB', '19+500', '20+000');
    expect(r.status).toBe(201);
    expect(r.body.from).toBe(19650);
    expect(r.body.lengthM).toBe(500);
  });
});

describe('Variant D: minimum length 100 m', () => {
  it('refuses short RFIs unless they fill a short gap between approved stretches', async () => {
    await approved(1, 'EMB', '0+000', '0+500');
    await approved(1, 'EMB', '0+560', '1+000');
    let r = await raise('c1', 1, 'EMB', '2+000', '2+060');
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('MIN_LENGTH');
    r = await raise('c1', 1, 'EMB', '0+500', '0+560');
    expect(r.status).toBe(201);
    expect(await layerKm('pm', 1, 'EMB')).toBe(0.94);
  });
  it('the minimum is a setting (0 switches it off)', async () => {
    await as('admin').patch('/api/settings', { min_rfi_length_m: 0 });
    expect((await raise('c1', 1, 'EMB', '3+000', '3+020')).status).toBe(201);
  });
  it('a correction from a partial approval may be shorter than 100 m', async () => {
    const r = await raise('c1', 1, 'EMB', '5+000', '5+400');
    const i = await toInspected('eng1', r.body.id);
    const p = await as('eng1').post(`/api/rfis/${r.body.id}/actions/partly-approve`, { version: i.version, approvedFrom: '5+000', approvedTo: '5+350', remarks: 'Edge' });
    const corr = p.body.revisions.find((x: any) => x.isCorrection);
    expect(corr.lengthM).toBe(50);
    expect((await as('c1').post(`/api/rfis/${corr.id}/actions/submit`)).status).toBe(200);
  });
});
