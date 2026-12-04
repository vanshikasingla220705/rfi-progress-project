/**
 * Sample data. Instead of inserting rows directly, the seeder *drives the real
 * service layer* with a simulated clock: contractors raise RFIs, engineers
 * schedule, inspect, approve, reject and partly approve them, day by day, for a
 * few months. So every seeded record obeys exactly the rules the app enforces,
 * and the audit trail is real.
 *
 * PKG1 is shaped for the panel's test scenario:
 *   GSB approved on 10+000-10+500 and 10+700-11+000 (10+500-10+700 rejected),
 *   no WMM anywhere yet, two engineers, and RFIs waiting in Inspected state.
 * PKG2 has a chainage equation (Variant C): at 14+600 the chainage jumps back to 14+450.
 * PKG3 has a revoked GSB approval (Variant B) with WMM and DBM at risk above it.
 */
import { clock } from './clock';
import { pool, query, withTx } from './db';
import { toLabel, toPosition } from './domain/chainage';
import { migrate, resetSchema } from './migrate';
import { hashPassword, loadActor } from './services/authService';
import { Actor, loadPackage } from './services/context';
import * as rfis from './services/rfiService';
import { uploadPlan } from './services/progressService';

const PASSWORD = 'Demo@123';
const IST = '+05:30';
const at = (date: string, time = '10:00') => new Date(`${date}T${time}:00${IST}`);
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86400_000);
const ymd = (d: Date) => new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10);

/** Small deterministic random generator, so the seed is the same every time. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const LAYERS = [
  { code: 'EMB', name: 'Embankment', curing: 0 },
  { code: 'SG', name: 'Subgrade', curing: 0 },
  { code: 'GSB', name: 'Granular Sub-Base', curing: 24 },
  { code: 'WMM', name: 'Wet Mix Macadam', curing: 48 },
  { code: 'DBM', name: 'Dense Bituminous Macadam', curing: 72 },
  { code: 'BC', name: 'Bituminous Concrete', curing: 0 },
];

const WORK: Record<string, string[]> = {
  EMB: ['Embankment filled and compacted in 200 mm layers; FDD tests done every 1000 sqm', 'Embankment raised to design level, side slopes trimmed', 'Embankment completed with approved borrow soil, field density recorded'],
  SG: ['Subgrade 500 mm compacted, CBR test results attached', 'Subgrade top levels checked against design at 25 m grid', 'Subgrade completed; camber and super-elevation checked'],
  GSB: ['GSB Grade-I laid in 2 layers, compacted with 10 t roller', 'GSB laid 200 mm thick, gradation test passed', 'GSB completed; levels checked, density tests attached'],
  WMM: ['WMM laid by paver in 2 layers of 125 mm', 'WMM completed; surface regularity checked with 3 m straight edge', 'WMM laid and compacted; moisture content within OMC ±1%'],
  DBM: ['DBM 60 mm laid with sensor paver; temperature log attached', 'DBM completed; core cutting samples taken', 'Prime and tack coat applied, DBM laid and rolled'],
  BC: ['BC 40 mm laid; Marshall test results attached', 'BC wearing course completed; surface texture checked', 'BC laid with paver, joints cut and sealed'],
};
const INSPECTION = [
  'Levels checked at 25 m intervals, within tolerance',
  'Density tests witnessed at 3 locations, results satisfactory',
  'Visual inspection done; camber and cross-fall correct',
  'Thickness verified by test pits; matches drawings',
];
const REJECT = [
  'Field density below 97% at two locations; recompact and retest',
  'Levels out of tolerance (+25 mm) over part of the stretch',
  'Segregation observed; remove and relay the affected area',
  'Soft spots found after proof rolling; rectify',
];

// ---------------------------------------------------------------------------

async function insertBase() {
  const hash = await hashPassword(PASSWORD);
  const now = at('2026-06-01', '09:00');
  return withTx({ userId: null, username: 'seed', action: 'seed.setup', now }, async (db) => {
    const company = async (name: string) =>
      (await db.query(`INSERT INTO company (name) VALUES ($1) RETURNING id`, [name])).rows[0].id as number;
    const sharma = await company('Sharma Infra Projects Pvt Ltd');
    const deccan = await company('Deccan Roadways Ltd');
    const narmada = await company('Narmada Constructions Pvt Ltd');

    for (const [i, l] of LAYERS.entries()) {
      await db.query(`INSERT INTO layer (code, name, seq, curing_hours) VALUES ($1,$2,$3,$4)`, [l.code, l.name, i + 1, l.curing]);
    }
    const pkg = async (code: string, name: string, companyId: number) =>
      (await db.query(`INSERT INTO package (code, name, start_m, end_m, contractor_company_id) VALUES ($1,$2,0,20000,$3) RETURNING id`, [code, name, companyId])).rows[0].id as number;
    const p1 = await pkg('PKG1', 'NH-748 Belagavi Bypass, Km 0 to 20', sharma);
    const p2 = await pkg('PKG2', 'SH-20 Hubballi-Dharwad, Km 0 to 20', deccan);
    const p3 = await pkg('PKG3', 'NH-748 Ankola Section, Km 0 to 20', narmada);
    await db.query(`INSERT INTO chainage_equation (package_id, back_m, ahead_m, note) VALUES ($1, 14600, 14450, $2)`, [
      p2,
      'Realignment near Dharwad bypass: at 14+600 the chainage jumps back to 14+450',
    ]);

    const user = async (username: string, fullName: string, role: string, companyId: number | null, pkgs: number[]) => {
      const id = (
        await db.query(`INSERT INTO app_user (username, full_name, role, company_id, password_hash) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [
          username,
          fullName,
          role,
          companyId,
          hash,
        ])
      ).rows[0].id;
      for (const p of pkgs) await db.query(`INSERT INTO user_package (user_id, package_id) VALUES ($1,$2)`, [id, p]);
      return id as number;
    };
    await user('admin', 'Asha Verma (Admin)', 'ADMIN', null, []);
    await user('pm', 'Rakesh Iyer (Project Manager)', 'PM', null, []);
    await user('eng1', 'Er. Priya Nair', 'ENGINEER', null, [p1]);
    await user('eng2', 'Er. Arjun Mehta', 'ENGINEER', null, [p1, p2]);
    await user('eng3', 'Er. Kavita Rao', 'ENGINEER', null, [p2]);
    await user('eng4', 'Er. Rahul Desai', 'ENGINEER', null, [p3]);
    await user('contractor1', 'Vikram Sharma (Sharma Infra)', 'CONTRACTOR', sharma, [p1]);
    await user('contractor2', 'Neha Kulkarni (Deccan Roadways)', 'CONTRACTOR', deccan, [p2]);
    await user('contractor3', 'Imran Shaikh (Narmada Constructions)', 'CONTRACTOR', narmada, [p3]);

    for (const [k, v] of Object.entries({ min_rfi_length_m: 100, overdue_inspection_hours: 48, stuck_after_days: 30 })) {
      await db.query(`INSERT INTO setting (key, value) VALUES ($1, $2::jsonb)`, [k, JSON.stringify(v)]);
    }
    return { p1, p2, p3 };
  });
}

async function actorByName(username: string): Promise<Actor> {
  const id = (await query(`SELECT id FROM app_user WHERE username = $1`, [username]))[0].id;
  return (await loadActor(id))!;
}

// ---------------------------------------------------------------------------
// Day-by-day simulation of one package
// ---------------------------------------------------------------------------

interface SimLayer {
  code: string;
  startPos: number; // where this layer's work starts along the road
  target: number; // how far it should have got by the end
  firstDay: number; // days after the package start before this layer begins
  rate: number; // chance per working day of raising a new RFI
}

interface SimConfig {
  packageId: number;
  contractor: string;
  engineers: string[];
  start: Date;
  end: Date;
  seed: number;
  layers: SimLayer[];
  rejectRate: number;
  partlyRate: number;
}

async function simulate(cfg: SimConfig) {
  const rand = rng(cfg.seed);
  const pick = <T,>(xs: T[]) => xs[Math.floor(rand() * xs.length)];
  const contractor = await actorByName(cfg.contractor);
  const engineers = await Promise.all(cfg.engineers.map(actorByName));
  const pkg = await loadPackage(pool as any, cfg.packageId);
  const label = (pos: number) => toLabel(pos, pkg.alignment);
  const frontier = new Map(cfg.layers.map((l) => [l.code, l.startPos]));

  for (let day = cfg.start, n = 0; day < cfg.end; day = addDays(day, 1), n++) {
    const date = ymd(day);
    if (new Date(`${date}T12:00:00${IST}`).getUTCDay() === 0) continue; // Sundays off

    // --- contractor, morning ---
    clock.setNow(at(date, '10:15'));
    // Corrections from partial approvals, and rejected RFIs, are fixed and resubmitted after a couple of days.
    const fixes = await query(
      `SELECT r.id, r.status, r.version, r.is_correction, COALESCE(r.decided_at, r.created_at) AS since
         FROM rfi r WHERE r.package_id = $1
          AND ((r.status = 'DRAFT' AND r.is_correction) OR
               (r.status = 'REJECTED' AND NOT EXISTS (SELECT 1 FROM rfi c WHERE c.parent_id = r.id)))`,
      [cfg.packageId],
    );
    for (const f of fixes) {
      const ageDays = (clock.now().getTime() - new Date(f.since).getTime()) / 86400_000;
      if (ageDays < 2 + rand() * 3) continue;
      try {
        if (f.status === 'DRAFT') await rfis.act(contractor, f.id, 'submit', { version: f.version });
        else await rfis.act(contractor, f.id, 'resubmit', { version: f.version, description: 'Rectified as per inspection remarks; retested' });
      } catch {
        /* lower layer may be at risk; try again another day */
      }
    }
    for (const l of cfg.layers) {
      if (n < l.firstDay || rand() > l.rate) continue;
      const from = frontier.get(l.code)!;
      if (from >= l.target) continue;
      const openCount = (
        await query(`SELECT COUNT(*)::int AS c FROM rfi r JOIN layer y ON y.id = r.layer_id WHERE r.package_id = $1 AND y.code = $2 AND r.status IN ('SUBMITTED','SCHEDULED','INSPECTED')`, [
          cfg.packageId,
          l.code,
        ])
      )[0].c;
      if (openCount >= 3) continue;
      const len = Math.min(l.target - from, (6 + Math.floor(rand() * 7)) * 50); // 300-600 m
      const to = from + (l.target - from - len < 100 ? l.target - from : len);
      const preview = await rfis.previewRange(contractor, { packageId: cfg.packageId, layer: l.code, from: label(from), to: label(to) });
      if (!preview.ok) continue; // the layer below is not ready yet
      await rfis.createRfi(contractor, {
        packageId: cfg.packageId,
        layer: l.code,
        from: label(from),
        to: label(to),
        description: pick(WORK[l.code]),
        submit: true,
      });
      frontier.set(l.code, to);
    }
    // --- engineers, afternoon ---
    clock.setNow(at(date, '15:30'));
    const open = await query(
      `SELECT id, status, submitted_at, scheduled_at, version, from_m, to_m FROM rfi
        WHERE package_id = $1 AND status IN ('SUBMITTED','SCHEDULED') ORDER BY id`,
      [cfg.packageId],
    );
    for (const r of open) {
      const eng = pick(engineers);
      const ageH = (clock.now().getTime() - new Date(r.status === 'SUBMITTED' ? r.submitted_at : r.scheduled_at).getTime()) / 3600_000;
      if (r.status === 'SUBMITTED' && ageH > 18 && rand() < 0.8) {
        await rfis.act(eng, r.id, 'schedule', { version: r.version, inspectionPlannedAt: at(ymd(addDays(day, 1)), '11:00').toISOString() });
      } else if (r.status === 'SCHEDULED' && ageH > 18) {
        let v = (await rfis.act(eng, r.id, 'inspect', { version: r.version, notes: pick(INSPECTION) })).version;
        const roll = rand();
        if (roll < cfg.rejectRate) {
          await rfis.act(eng, r.id, 'reject', { version: v, remarks: pick(REJECT) });
        } else if (roll < cfg.rejectRate + cfg.partlyRate && r.to_m - r.from_m >= 300) {
          const cut = r.from_m + Math.round(((r.to_m - r.from_m) * (0.55 + rand() * 0.3)) / 50) * 50;
          await rfis.act(eng, r.id, 'partly_approve', {
            version: v,
            approvedFrom: label(r.from_m),
            approvedTo: label(cut),
            remarks: pick(REJECT),
          });
        } else {
          v = (await rfis.act(eng, r.id, 'approve', { version: v, remarks: 'Work found satisfactory' })).version;
        }
      }
    }

  }
}

/** Contractor raises an RFI and the engineer takes it through to a decision at fixed times. */
async function scripted(
  packageId: number,
  contractor: Actor,
  eng: Actor,
  layer: string,
  from: string,
  to: string,
  day: string,
  outcome: 'approve' | 'reject' | 'inspected' | 'scheduled' | 'submitted',
  remarks?: string,
) {
  clock.setNow(at(day, '09:30'));
  let r = await rfis.createRfi(contractor, { packageId, layer, from, to, description: WORK[layer][0], submit: true });
  if (outcome === 'submitted') return r;
  clock.setNow(at(day, '14:00'));
  r = await rfis.act(eng, r.id, 'schedule', { version: r.version, inspectionPlannedAt: at(ymd(addDays(new Date(`${day}T12:00:00${IST}`), 1)), '11:00').toISOString() });
  if (outcome === 'scheduled') return r;
  clock.setNow(at(ymd(addDays(new Date(`${day}T12:00:00${IST}`), 1)), '12:00'));
  r = await rfis.act(eng, r.id, 'inspect', { version: r.version, notes: INSPECTION[0] });
  if (outcome === 'inspected') return r;
  clock.setNow(at(ymd(addDays(new Date(`${day}T12:00:00${IST}`), 1)), '16:00'));
  if (outcome === 'reject') return rfis.act(eng, r.id, 'reject', { version: r.version, remarks: remarks ?? REJECT[3] });
  return rfis.act(eng, r.id, 'approve', { version: r.version, remarks: 'Work found satisfactory' });
}

function planCsv(rows: [string, string, number, number][]): string {
  // [layer, first month, number of months, km per month]
  const out = ['month,layer,planned_km'];
  for (const [layer, first, months, km] of rows) {
    let [y, m] = first.split('-').map(Number);
    for (let i = 0; i < months; i++) {
      out.push(`${y}-${String(m).padStart(2, '0')},${layer},${km}`);
      m++;
      if (m > 12) {
        m = 1;
        y++;
      }
    }
  }
  return out.join('\n');
}

export async function seed(): Promise<void> {
  const t0 = Date.now();
  const { p1, p2, p3 } = await insertBase();
  const end = at('2026-11-28', '18:00');

  // ---------------- PKG3: longest running, with a revoked approval ----------------
  await simulate({
    packageId: p3,
    contractor: 'contractor3',
    engineers: ['eng4'],
    start: at('2026-06-15'),
    end,
    seed: 3,
    rejectRate: 0.08,
    partlyRate: 0.08,
    layers: [
      { code: 'EMB', startPos: 0, target: 18500, firstDay: 0, rate: 0.42 },
      { code: 'SG', startPos: 0, target: 16000, firstDay: 18, rate: 0.4 },
      { code: 'GSB', startPos: 0, target: 12500, firstDay: 35, rate: 0.36 },
      { code: 'WMM', startPos: 0, target: 8500, firstDay: 55, rate: 0.3 },
      { code: 'DBM', startPos: 0, target: 5500, firstDay: 80, rate: 0.26 },
      { code: 'BC', startPos: 0, target: 2000, firstDay: 115, rate: 0.2 },
    ],
  });

  // ---------------- PKG2: chainage equation at 14+600 -> 14+450 ----------------
  await simulate({
    packageId: p2,
    contractor: 'contractor2',
    engineers: ['eng3', 'eng2'],
    start: at('2026-07-01'),
    end,
    seed: 2,
    rejectRate: 0.07,
    partlyRate: 0.07,
    layers: [
      { code: 'EMB', startPos: 9000, target: 18000, firstDay: 0, rate: 0.35 },
      { code: 'SG', startPos: 9000, target: 16500, firstDay: 20, rate: 0.33 },
      { code: 'GSB', startPos: 9000, target: 15600, firstDay: 40, rate: 0.3 },
      { code: 'WMM', startPos: 9000, target: 13000, firstDay: 62, rate: 0.26 },
      { code: 'DBM', startPos: 9000, target: 11000, firstDay: 90, rate: 0.22 },
    ],
  });

  // ---------------- PKG1: the panel scenario ----------------
  await simulate({
    packageId: p1,
    contractor: 'contractor1',
    engineers: ['eng1', 'eng2'],
    start: at('2026-09-14'),
    end: at('2026-11-12', '18:00'),
    seed: 1,
    rejectRate: 0.06,
    partlyRate: 0.06,
    layers: [
      { code: 'EMB', startPos: 6000, target: 13000, firstDay: 0, rate: 0.5 },
      { code: 'SG', startPos: 6000, target: 12000, firstDay: 10, rate: 0.48 },
      { code: 'GSB', startPos: 6000, target: 10000, firstDay: 22, rate: 0.45 },
    ],
  });
  const c1 = await actorByName('contractor1');
  const e1 = await actorByName('eng1');
  const e2 = await actorByName('eng2');
  // Make sure EMB and SG are approved up to 13+000 / 12+000 before the scripted GSB work.
  await finishLayer(p1, 'EMB', 13000, c1, e1, '2026-11-13');
  await finishLayer(p1, 'SG', 12000, c1, e1, '2026-11-14');
  await finishLayer(p1, 'GSB', 10000, c1, e1, '2026-11-16');
  await scripted(p1, c1, e1, 'GSB', '10+000', '10+500', '2026-11-18', 'approve');
  await scripted(p1, c1, e2, 'GSB', '10+500', '10+700', '2026-11-18', 'reject', 'Soft spots found after proof rolling between 10+520 and 10+680; remove and relay');
  await scripted(p1, c1, e1, 'GSB', '10+700', '11+000', '2026-11-19', 'approve');
  // Waiting work for the demo: two RFIs ready for a decision (two-browser test), one scheduled, one overdue.
  await scripted(p1, c1, e1, 'SG', '12+000', '12+500', '2026-11-30', 'inspected');
  await scripted(p1, c1, e2, 'EMB', '13+000', '13+500', '2026-11-30', 'inspected');
  await scripted(p1, c1, e2, 'GSB', '11+000', '11+400', '2026-11-27', 'scheduled');
  await scripted(p1, c1, e1, 'EMB', '13+500', '14+000', '2026-11-27', 'submitted');

  // ---------------- PKG3: Variant B, a failed lab test on GSB ----------------
  const e4 = await actorByName('eng4');
  clock.setNow(at('2026-11-24', '17:00'));
  await rfis.revokeApproval(e4, p3, {
    layer: 'GSB',
    from: '4+200',
    to: '4+400',
    reason: 'Lab test failed: field dry density 93.8% against 98% required (cores taken 22-Nov)',
    labReference: 'QC/LAB/GSB/2026/118',
  });
  // An overdue RFI on PKG3 as well
  const c3 = await actorByName('contractor3');
  const p3Last = (await query(`SELECT MAX(to_m) AS m FROM rfi r JOIN layer l ON l.id = r.layer_id WHERE r.package_id = $1 AND l.code = 'EMB'`, [p3]))[0].m;
  if (p3Last < 19500) await scripted(p3, c3, e4, 'EMB', toLabel(p3Last, (await loadPackage(pool as any, p3)).alignment), toLabel(p3Last + 400, (await loadPackage(pool as any, p3)).alignment), '2026-11-28', 'submitted');

  // ---------------- Monthly plans (uploaded by the PM) ----------------
  const pm = await actorByName('pm');
  clock.setNow(at('2026-06-10', '11:00'));
  await uploadPlan(pm, p3, planCsv([
    ['EMB', '2026-06', 8, 2.5], ['SG', '2026-07', 8, 2.5], ['GSB', '2026-08', 8, 2.5],
    ['WMM', '2026-09', 8, 2.5], ['DBM', '2026-10', 8, 2.5], ['BC', '2026-11', 8, 2.5],
  ]), 'PKG3-plan-2026-27.csv');
  clock.setNow(at('2026-06-25', '11:00'));
  await uploadPlan(pm, p2, planCsv([
    ['EMB', '2026-07', 8, 2.5], ['SG', '2026-08', 8, 2.5], ['GSB', '2026-09', 8, 2.5],
    ['WMM', '2026-10', 8, 2.5], ['DBM', '2026-11', 8, 2.5], ['BC', '2027-01', 8, 2.5],
  ]), 'PKG2-plan-2026-27.csv');
  clock.setNow(at('2026-09-10', '11:00'));
  await uploadPlan(pm, p1, planCsv([
    ['EMB', '2026-09', 8, 2.5], ['SG', '2026-10', 8, 2.5], ['GSB', '2026-10', 8, 2.5],
    ['WMM', '2026-11', 8, 2.5], ['DBM', '2027-01', 8, 2.5], ['BC', '2027-02', 8, 2.5],
  ]), 'PKG1-plan-2026-27.csv');

  clock.reset();
  const n = (await query(`SELECT COUNT(*)::int AS n FROM rfi`))[0].n;
  console.log(`Seeded ${n} RFIs in ${((Date.now() - t0) / 1000).toFixed(1)} s. All users have the password ${PASSWORD}`);
}

/** Raise and approve RFIs until `layer` is approved continuously up to `target` (used to tidy PKG1). */
async function finishLayer(packageId: number, layer: string, target: number, c: Actor, e: Actor, day: string) {
  const pkg = await loadPackage(pool as any, packageId);
  for (let guard = 0; guard < 20; guard++) {
    // Clear anything still in flight on this layer first.
    clock.setNow(at(day, '09:00'));
    const pending = await query(
      `SELECT r.id, r.status, r.version, r.is_correction FROM rfi r JOIN layer l ON l.id = r.layer_id
        WHERE r.package_id = $1 AND l.code = $2 AND (r.status IN ('SUBMITTED','SCHEDULED','INSPECTED','DRAFT')
              OR (r.status = 'REJECTED' AND NOT EXISTS (SELECT 1 FROM rfi x WHERE x.parent_id = r.id)))`,
      [packageId, layer],
    );
    if (pending.length === 0) break;
    for (const p of pending) {
      let r: any = { id: p.id, version: p.version, status: p.status };
      if (r.status === 'DRAFT') r = await rfis.act(c, r.id, 'submit', { version: r.version });
      if (r.status === 'REJECTED') r = await rfis.act(c, r.id, 'resubmit', { version: r.version });
      if (r.status === 'SUBMITTED') r = await rfis.act(e, r.id, 'schedule', { version: r.version, inspectionPlannedAt: at(day, '11:00').toISOString() });
      if (r.status === 'SCHEDULED') r = await rfis.act(e, r.id, 'inspect', { version: r.version, notes: INSPECTION[1] });
      if (r.status === 'INSPECTED') await rfis.act(e, r.id, 'approve', { version: r.version, remarks: 'Satisfactory' });
    }
  }
  const covered = (
    await query(
      `SELECT MAX(s.to_m) AS m FROM approved_stretch s JOIN layer l ON l.id = s.layer_id WHERE s.package_id = $1 AND l.code = $2 AND s.revoked_at IS NULL`,
      [packageId, layer],
    )
  )[0].m ?? 0;
  if (covered < target) {
    await scripted(packageId, c, e, layer, toLabel(covered, pkg.alignment), toLabel(target, pkg.alignment), day, 'approve');
  }
}

export async function seedIfEmpty(): Promise<void> {
  const users = (await query(`SELECT COUNT(*)::int AS n FROM app_user`))[0].n;
  if (users > 0) return;
  console.log('Empty database: loading sample data (takes under a minute)...');
  await seed();
}

if (require.main === module) {
  (async () => {
    if (process.argv.includes('--reset')) {
      await resetSchema();
      await migrate();
      await seed();
    } else {
      await migrate();
      await seedIfEmpty();
    }
    await pool.end();
  })().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}

export { toPosition };
