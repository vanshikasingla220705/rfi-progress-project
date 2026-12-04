import { clock } from '../clock';
import { query, reader, withTx } from '../db';
import { rangeLabel, segments, toLabel, toPosition } from '../domain/chainage';
import { Interval, union } from '../domain/intervals';
import { coverageByLayer, isActive, progressByLayer, stripSegments, stuckStretches } from '../domain/progress';
import { PlanRow, monthStart, nextMonth, parsePlanCsv, plannedCumulativeKm, scheduleVariance, weeklyDates } from '../domain/schedule';
import { AppError } from '../errors';
import {
  Actor,
  PackageCtx,
  SETTINGS_DEFAULTS,
  assertPackageAccess,
  canSeeAllPackages,
  getSetting,
  loadLayers,
  loadPackage,
  loadStretches,
  requireRole,
  resolveLayer,
} from './context';
import { listRfis } from './rfiService';

function parseAsOf(asOf?: string): Date {
  const now = clock.now();
  if (!asOf) return now;
  // A plain date means "at the end of that day" in IST.
  const d = /^\d{4}-\d{2}-\d{2}$/.test(asOf) ? new Date(`${asOf}T23:59:59.999+05:30`) : new Date(asOf);
  if (Number.isNaN(d.getTime())) throw new AppError(400, 'VALIDATION', `"${asOf}" is not a date`);
  return d > now ? now : d;
}

function packageInfo(pkg: PackageCtx) {
  const segs = segments(pkg.alignment);
  const ticks: { pos: number; label: string }[] = [];
  for (let pos = 0; pos <= pkg.lengthM; pos += 1000) ticks.push({ pos, label: toLabel(pos, pkg.alignment) });
  if (ticks[ticks.length - 1].pos !== pkg.lengthM) ticks.push({ pos: pkg.lengthM, label: toLabel(pkg.lengthM, pkg.alignment) });
  return {
    id: pkg.id,
    code: pkg.code,
    name: pkg.name,
    lengthM: pkg.lengthM,
    startLabel: toLabel(0, pkg.alignment),
    endLabel: toLabel(pkg.lengthM, pkg.alignment),
    equations: pkg.alignment.equations.map((e, i) => ({
      pos: segs[i + 1].posFrom,
      back: toLabel(segs[i + 1].posFrom, pkg.alignment),
      ahead: `${Math.floor(e.aheadM / 1000)}+${String(e.aheadM % 1000).padStart(3, '0')}`,
    })),
    segments: segs,
    ticks,
  };
}

export async function getStrip(actor: Actor, packageId: number, asOfText?: string) {
  assertPackageAccess(actor, packageId);
  const asOf = parseAsOf(asOfText);
  const live = clock.now().getTime() - asOf.getTime() < 60_000;
  const pkg = await loadPackage(reader, packageId);
  const layers = await loadLayers(reader);
  const stretches = await loadStretches(reader, packageId);
  const coverage = coverageByLayer(layers, stretches, asOf);
  // Open/rejected RFI statuses are only known for "now"; a past date shows approvals as they stood then.
  const rfis = live
    ? (
        await query(
          `SELECT layer_id, status, from_m, to_m, is_correction FROM rfi WHERE package_id = $1 AND status <> 'APPROVED'`,
          [packageId],
        )
      ).map((r) => ({ layerId: r.layer_id, status: r.status, from: r.from_m, to: r.to_m, isCorrection: r.is_correction }))
    : [];
  const revoked = stretches
    .filter((s) => s.revocationId !== null && s.revokedAt !== null && s.revokedAt <= asOf)
    .map((s) => ({ layerId: s.layerId, from: s.from, to: s.to }));
  const segs = stripSegments({ layers, coverage, rfis, revoked, packageLengthM: pkg.lengthM });
  const prog = progressByLayer(layers, stretches, asOf, pkg.lengthM);
  return {
    package: packageInfo(pkg),
    asOf,
    live,
    layers: layers.map((l) => ({
      id: l.id,
      code: l.code,
      name: l.name,
      doneM: prog.find((p) => p.layerId === l.id)!.doneM,
      atRiskM: prog.find((p) => p.layerId === l.id)!.atRiskM,
      segments: segs.get(l.id)!.map((s) => ({ ...s, label: rangeLabel(s.from, s.to, pkg.alignment) })),
    })),
  };
}

export async function getProgress(actor: Actor, packageId: number, asOfText?: string) {
  assertPackageAccess(actor, packageId);
  const asOf = parseAsOf(asOfText);
  const pkg = await loadPackage(reader, packageId);
  const layers = await loadLayers(reader);
  const stretches = await loadStretches(reader, packageId);
  return {
    package: { id: pkg.id, code: pkg.code, lengthM: pkg.lengthM },
    asOf,
    layers: progressByLayer(layers, stretches, asOf, pkg.lengthM).map((p) => ({
      ...p,
      doneKm: Math.round(p.doneM) / 1000,
      atRiskKm: Math.round(p.atRiskM) / 1000,
    })),
  };
}

/** RFIs (and approval history) touching one stretch of one layer - for the strip view click. */
export async function stretchDetails(actor: Actor, packageId: number, layerRef: string, from: number, to: number) {
  assertPackageAccess(actor, packageId);
  const pkg = await loadPackage(reader, packageId);
  const layer = await resolveLayer(reader, layerRef);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) throw new AppError(400, 'VALIDATION', 'Bad range');
  const rfis = (await listRfis(actor, { packageId, layer: layer.code, limit: 1000 })).filter(
    (r) => r.from < to && from < r.to,
  );
  const stretches = (await loadStretches(reader, packageId)).filter(
    (s) => s.layerId === layer.id && s.from < to && from < s.to && (s.revokedAt === null || s.revocationId !== null),
  );
  return {
    layer: layer.code,
    range: rangeLabel(from, to, pkg.alignment),
    rfis,
    approvals: stretches.map((s) => ({
      rfiId: s.rfiId,
      rfiNumber: s.rfiNumber,
      label: rangeLabel(s.from, s.to, pkg.alignment),
      approvedAt: s.approvedAt,
      revokedAt: s.revokedAt,
    })),
  };
}

// ---------------------------------------------------------------------------
// Plan
// ---------------------------------------------------------------------------

async function latestPlan(packageId: number): Promise<{ upload: any | null; rows: PlanRow[] }> {
  const upload = (
    await query(
      `SELECT pu.*, u.full_name FROM plan_upload pu JOIN app_user u ON u.id = pu.uploaded_by
        WHERE pu.package_id = $1 ORDER BY pu.id DESC LIMIT 1`,
      [packageId],
    )
  )[0];
  if (!upload) return { upload: null, rows: [] };
  const rows = (await query(`SELECT layer_id, month, planned_km FROM plan_row WHERE upload_id = $1`, [upload.id])).map((r) => ({
    layerId: r.layer_id,
    month: r.month,
    plannedKm: Number(r.planned_km),
  }));
  return { upload, rows };
}

export async function getPlan(actor: Actor, packageId: number) {
  assertPackageAccess(actor, packageId);
  const layers = await loadLayers(reader);
  const { upload, rows } = await latestPlan(packageId);
  const months = [...new Set(rows.map((r) => r.month))].sort();
  return {
    upload: upload
      ? { id: upload.id, uploadedBy: upload.full_name, uploadedAt: upload.uploaded_at, fileName: upload.file_name, rowCount: upload.row_count }
      : null,
    months,
    layers: layers.map((l) => ({
      code: l.code,
      values: months.map((m) => rows.find((r) => r.layerId === l.id && r.month === m)?.plannedKm ?? 0),
    })),
    csv: ['month,layer,planned_km', ...months.flatMap((m) => layers.map((l) => `${m},${l.code},${rows.find((r) => r.layerId === l.id && r.month === m)?.plannedKm ?? 0}`))].join('\n'),
  };
}

export async function uploadPlan(actor: Actor, packageId: number, csv: string, fileName?: string) {
  requireRole(actor, 'PM', 'ADMIN');
  assertPackageAccess(actor, packageId);
  if (typeof csv !== 'string' || csv.length > 200_000) throw new AppError(400, 'VALIDATION', 'Send the plan as CSV text (max 200 KB)');
  const pkg = await loadPackage(reader, packageId);
  const layers = await loadLayers(reader);
  const { rows, errors } = parsePlanCsv(csv, new Map(layers.map((l) => [l.code, l.id])));
  for (const l of layers) {
    const total = rows.filter((r) => r.layerId === l.id).reduce((s, r) => s + r.plannedKm, 0);
    if (total > pkg.lengthM / 1000 + 1e-6) {
      errors.push(`${l.code}: the plan adds up to ${total.toFixed(3)} km, more than the package length (${pkg.lengthM / 1000} km)`);
    }
  }
  if (rows.length === 0 && errors.length === 0) errors.push('The file has no plan rows');
  if (errors.length) throw new AppError(422, 'PLAN_INVALID', `The plan was not loaded: ${errors.length} problem(s) found`, { errors });
  await withTx({ userId: actor.id, username: actor.username, action: 'plan.upload', now: clock.now() }, async (db) => {
    const up = (
      await db.query(
        `INSERT INTO plan_upload (package_id, uploaded_by, uploaded_at, file_name, row_count) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [packageId, actor.id, clock.now(), fileName ?? 'plan.csv', rows.length],
      )
    ).rows[0];
    for (const r of rows) {
      await db.query(`INSERT INTO plan_row (upload_id, package_id, layer_id, month, planned_km) VALUES ($1,$2,$3,$4,$5)`, [
        up.id,
        packageId,
        r.layerId,
        r.month,
        r.plannedKm,
      ]);
    }
  });
  return getPlan(actor, packageId);
}

export async function plannedVsActual(actor: Actor, packageId: number) {
  assertPackageAccess(actor, packageId);
  const now = clock.now();
  const pkg = await loadPackage(reader, packageId);
  const layers = await loadLayers(reader);
  const stretches = await loadStretches(reader, packageId);
  const { rows } = await latestPlan(packageId);
  const months = [...new Set(rows.map((r) => r.month))].sort();
  const firstApproval = stretches.reduce<Date | null>((m, s) => (!m || s.approvedAt < m ? s.approvedAt : m), null);
  const start = new Date(
    Math.min(months.length ? monthStart(months[0]).getTime() : now.getTime(), firstApproval ? firstApproval.getTime() : now.getTime()),
  );
  const end = new Date(Math.max(now.getTime(), months.length ? monthStart(nextMonth(months[months.length - 1])).getTime() : now.getTime()));
  const dates = weeklyDates(start, end);
  if (dates[dates.length - 1].getTime() !== now.getTime() && now < end) {
    dates.push(now);
    dates.sort((a, b) => a.getTime() - b.getTime());
  }
  const actualAt = dates.map((d) => (d <= now ? progressByLayer(layers, stretches, d, pkg.lengthM) : null));
  const today = progressByLayer(layers, stretches, now, pkg.lengthM);
  return {
    package: { id: pkg.id, code: pkg.code, lengthKm: pkg.lengthM / 1000 },
    now,
    hasPlan: rows.length > 0,
    dates,
    layers: layers.map((l) => {
      const planRows = rows.filter((r) => r.layerId === l.id);
      const actualKm = today.find((p) => p.layerId === l.id)!.doneM / 1000;
      return {
        code: l.code,
        name: l.name,
        planned: dates.map((d) => Math.round(plannedCumulativeKm(planRows, d) * 1000) / 1000),
        actual: actualAt.map((p) => (p ? p.find((x) => x.layerId === l.id)!.doneM / 1000 : null)),
        actualKm,
        schedule: scheduleVariance(planRows, actualKm, now),
      };
    }),
  };
}

// ---------------------------------------------------------------------------
// Stuck stretches and waiting RFIs
// ---------------------------------------------------------------------------

export async function getStuck(actor: Actor, packageId: number) {
  assertPackageAccess(actor, packageId);
  const now = clock.now();
  const pkg = await loadPackage(reader, packageId);
  const layers = await loadLayers(reader);
  const stretches = await loadStretches(reader, packageId);
  const days = Number(await getSetting(reader, 'stuck_after_days', SETTINGS_DEFAULTS.stuck_after_days));
  const hours = Number(await getSetting(reader, 'overdue_inspection_hours', SETTINGS_DEFAULTS.overdue_inspection_hours));
  const started = new Map<number, Interval[]>();
  const rfis = await query(`SELECT layer_id, from_m, to_m FROM rfi WHERE package_id = $1 AND status <> 'DRAFT'`, [packageId]);
  for (const l of layers) {
    started.set(
      l.id,
      union([
        ...rfis.filter((r) => r.layer_id === l.id).map((r) => ({ from: r.from_m, to: r.to_m })),
        ...stretches.filter((s) => s.layerId === l.id && isActive(s, now)),
      ]),
    );
  }
  const code = (id: number) => layers.find((l) => l.id === id)!.code;
  // Merge touching pieces of the same layer into one stuck stretch, keeping the
  // range of idle days (the stretch was approved by several RFIs on different dates).
  const pieces = stuckStretches({ layers, stretches, startedByLayer: started, now, days }).sort(
    (a, b) => a.layerId - b.layerId || a.from - b.from,
  );
  const merged: { layerId: number; nextLayerId: number; from: number; to: number; minIdle: number; maxIdle: number; lastApproval: Date }[] = [];
  for (const p of pieces) {
    const last = merged[merged.length - 1];
    if (last && last.layerId === p.layerId && last.to === p.from) {
      last.to = p.to;
      last.minIdle = Math.min(last.minIdle, p.idleDays);
      last.maxIdle = Math.max(last.maxIdle, p.idleDays);
      if (p.approvedAt > last.lastApproval) last.lastApproval = p.approvedAt;
    } else {
      merged.push({ layerId: p.layerId, nextLayerId: p.nextLayerId, from: p.from, to: p.to, minIdle: p.idleDays, maxIdle: p.idleDays, lastApproval: p.approvedAt });
    }
  }
  const stuck = merged
    .map((s) => ({
      layer: code(s.layerId),
      nextLayer: code(s.nextLayerId),
      from: s.from,
      to: s.to,
      label: rangeLabel(s.from, s.to, pkg.alignment),
      lengthM: s.to - s.from,
      lastApprovedAt: s.lastApproval,
      idleDays: s.minIdle,
      maxIdleDays: s.maxIdle,
    }))
    .sort((a, b) => b.maxIdleDays - a.maxIdleDays);
  const waiting = await listRfis(actor, { packageId, overdue: true, limit: 1000 });
  return { thresholdDays: days, thresholdHours: hours, stuck, waiting };
}

/** One card per package for the landing dashboard. */
export async function overview(actor: Actor) {
  const pkgs = canSeeAllPackages(actor)
    ? await query(`SELECT id FROM package ORDER BY code`)
    : await query(`SELECT id FROM package WHERE id = ANY($1) ORDER BY code`, [actor.packageIds]);
  const out = [];
  for (const p of pkgs) {
    const [pva, stuck] = await Promise.all([plannedVsActual(actor, p.id), getStuck(actor, p.id)]);
    const pkg = await loadPackage(reader, p.id);
    const counts = (
      await query(
        `SELECT COUNT(*) FILTER (WHERE status IN ('SUBMITTED','SCHEDULED','INSPECTED')) AS open,
                COUNT(*) FILTER (WHERE at_risk) AS at_risk,
                COUNT(*) FILTER (WHERE status = 'DRAFT' AND is_correction) AS corrections
           FROM rfi WHERE package_id = $1`,
        [p.id],
      )
    )[0];
    out.push({
      id: pkg.id,
      code: pkg.code,
      name: pkg.name,
      lengthKm: pkg.lengthM / 1000,
      hasEquation: pkg.alignment.equations.length > 0,
      layers: pva.layers.map((l) => ({ code: l.code, actualKm: l.actualKm, schedule: l.schedule })),
      openRfis: counts.open,
      atRisk: counts.at_risk,
      waitingCorrections: counts.corrections,
      overdueInspections: stuck.waiting.length,
      stuckStretches: stuck.stuck.length,
    });
  }
  return out;
}

export { toPosition };
