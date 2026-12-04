/**
 * RFI workflow. Every change goes through `withTx`, which records who, what and
 * when for the audit triggers. Every change that can affect a chainage range
 * takes a per-package advisory lock first and then locks the RFI row, always in
 * that order, so concurrent requests are serialised without deadlocks.
 */
import { z } from 'zod';
import { clock } from '../clock';
import { Db, query, reader, withTx } from '../db';
import { rangeLabel, toLabel, toPosition } from '../domain/chainage';
import { Interval, covers, intersect, subtract, union } from '../domain/intervals';
import { coverageByLayer, isActive } from '../domain/progress';
import {
  LayerRec,
  OpenRfiRec,
  Violation,
  checkLayerBelow,
  checkMinLength,
  checkOverlap,
  checkRange,
  formatIst,
} from '../domain/rules';
import {
  OPEN_STATUSES,
  RfiAction,
  RfiStatus,
  STATUS_LABEL,
  TRANSITIONS,
  assertTransition,
  availableActions,
} from '../domain/stateMachine';
import { AppError, notFound } from '../errors';
import {
  Actor,
  PackageCtx,
  SETTINGS_DEFAULTS,
  assertPackageAccess,
  canSeeAllPackages,
  getSetting,
  layerBelow,
  loadLayers,
  loadPackage,
  loadStretches,
  requireRole,
  resolveLayer,
} from './context';

type Queryable = Pick<Db, 'query'>;

export function formatRfiNumber(pkgCode: string, layerCode: string, baseNo: number, revision: number): string {
  return `${pkgCode}/${layerCode}/${String(baseNo).padStart(4, '0')}${revision > 0 ? `/R${revision}` : ''}`;
}

export async function lockPackage(db: Db, packageId: number): Promise<void> {
  await db.query(`SELECT pg_advisory_xact_lock(1, $1)`, [packageId]);
}

function txCtx(actor: Actor, action: string) {
  return { userId: actor.id, username: actor.username, action, now: clock.now() };
}

// ---------------------------------------------------------------------------
// Rule evaluation
// ---------------------------------------------------------------------------

/**
 * Evaluate every rule for raising an RFI of `layer` on `range`. Returns all
 * violations (empty = OK). Used both for the live preview in the form and,
 * under the package lock, when the RFI is actually submitted.
 */
export async function evaluateRange(
  db: Queryable,
  args: {
    pkg: PackageCtx;
    layer: LayerRec;
    layers: LayerRec[];
    range: Interval;
    excludeRfiId?: number;
    isRevision: boolean;
    now: Date;
  },
): Promise<Violation[]> {
  const { pkg, layer, layers, range, excludeRfiId, isRevision, now } = args;
  const bad = checkRange(range, pkg.alignment);
  if (bad.length) return bad;

  const stretches = await loadStretches(db, pkg.id);
  const coverage = coverageByLayer(layers, stretches, now);
  const lower = layerBelow(layers, layer);
  const active = stretches.filter((s) => isActive(s, now));

  const open: OpenRfiRec[] = (
    await db.query(
      `SELECT id, rfi_number, status, from_m, to_m FROM rfi
        WHERE package_id = $1 AND layer_id = $2 AND status = ANY($3) AND id <> $4`,
      [pkg.id, layer.id, OPEN_STATUSES, excludeRfiId ?? 0],
    )
  ).rows.map((r: any) => ({ id: r.id, number: r.rfi_number, status: r.status, from: r.from_m, to: r.to_m }));

  const sameLayerApproved = active.filter((s) => s.layerId === layer.id);
  const minLength = Number(await getSetting(db, 'min_rfi_length_m', SETTINGS_DEFAULTS.min_rfi_length_m));

  return [
    ...checkLayerBelow({
      range,
      lower,
      lowerSound: lower ? coverage.get(lower.id)!.sound : [],
      lowerStretches: lower ? active.filter((s) => s.layerId === lower.id) : [],
      now,
      alignment: pkg.alignment,
    }),
    ...checkOverlap({ range, layer, sameLayerApproved, sameLayerOpen: open, alignment: pkg.alignment }),
    ...checkMinLength({
      range,
      layer,
      minLength,
      isRevision,
      sameLayerApproved: union(sameLayerApproved),
      alignment: pkg.alignment,
    }),
  ];
}

function throwIfViolations(layer: LayerRec, violations: Violation[], verb = 'raised'): void {
  if (violations.length === 0) return;
  throw new AppError(
    422,
    violations[0].code,
    violations.length === 1
      ? `${layer.code} RFI cannot be ${verb}: ${violations[0].message}`
      : `${layer.code} RFI cannot be ${verb}: ${violations.map((v) => v.message).join('; ')}`,
    { violations },
  );
}

/** Live check for the "Raise RFI" form. Accepts chainage text such as 10+500. */
export async function previewRange(
  actor: Actor,
  input: { packageId: number; layer: string | number; from: string; to: string; excludeRfiId?: number; isRevision?: boolean },
) {
  assertPackageAccess(actor, input.packageId);
  const db = reader;
  const pkg = await loadPackage(db, input.packageId);
  const layers = await loadLayers(db);
  const layer = await resolveLayer(db, input.layer);
  const range = { from: toPosition(input.from, pkg.alignment), to: toPosition(input.to, pkg.alignment) };
  const violations = await evaluateRange(db, {
    pkg,
    layer,
    layers,
    range,
    excludeRfiId: input.excludeRfiId,
    isRevision: !!input.isRevision,
    now: clock.now(),
  });
  return { ok: violations.length === 0, lengthM: range.to - range.from, range, violations };
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

const RFI_SELECT = `
  SELECT r.*, p.code AS package_code, l.code AS layer_code, l.name AS layer_name, l.seq AS layer_seq,
         cb.full_name AS created_by_name, sb.full_name AS submitted_by_name, sc.full_name AS scheduled_by_name,
         ib.full_name AS inspected_by_name, db.full_name AS decided_by_name, lb.full_name AS last_action_by_name
    FROM rfi r
    JOIN package p ON p.id = r.package_id
    JOIN layer l ON l.id = r.layer_id
    JOIN app_user cb ON cb.id = r.created_by
    LEFT JOIN app_user sb ON sb.id = r.submitted_by
    LEFT JOIN app_user sc ON sc.id = r.scheduled_by
    LEFT JOIN app_user ib ON ib.id = r.inspected_by
    LEFT JOIN app_user db ON db.id = r.decided_by
    LEFT JOIN app_user lb ON lb.id = r.last_action_by`;

const alignmentCache = new Map<number, { at: number; pkg: PackageCtx }>();
async function pkgCached(db: Queryable, id: number): Promise<PackageCtx> {
  const hit = alignmentCache.get(id);
  if (hit && Date.now() - hit.at < 5_000) return hit.pkg;
  const pkg = await loadPackage(db, id);
  alignmentCache.set(id, { at: Date.now(), pkg });
  return pkg;
}
export function clearPackageCache(): void {
  alignmentCache.clear();
}

export function rfiDto(r: any, pkg: PackageCtx, now: Date, overdueHours: number) {
  const a = pkg.alignment;
  const waitingSince = r.submitted_at ? new Date(r.submitted_at) : null;
  const waiting = r.status === 'SUBMITTED' || r.status === 'SCHEDULED';
  const hoursWaiting = waiting && waitingSince ? (now.getTime() - waitingSince.getTime()) / 3600_000 : null;
  return {
    id: r.id,
    number: r.rfi_number,
    baseNo: r.base_no,
    revision: r.revision,
    packageId: r.package_id,
    packageCode: r.package_code,
    layerId: r.layer_id,
    layerCode: r.layer_code,
    layerName: r.layer_name,
    from: r.from_m,
    to: r.to_m,
    fromLabel: toLabel(r.from_m, a),
    toLabel: toLabel(r.to_m, a),
    lengthM: r.to_m - r.from_m,
    status: r.status as RfiStatus,
    statusLabel: STATUS_LABEL[r.status as RfiStatus],
    description: r.description,
    parentId: r.parent_id,
    isCorrection: r.is_correction,
    createdBy: r.created_by_name,
    createdAt: r.created_at,
    submittedBy: r.submitted_by_name,
    submittedAt: r.submitted_at,
    scheduledBy: r.scheduled_by_name,
    scheduledAt: r.scheduled_at,
    inspectionPlannedAt: r.inspection_planned_at,
    inspectedBy: r.inspected_by_name,
    inspectedAt: r.inspected_at,
    inspectionNotes: r.inspection_notes,
    decidedBy: r.decided_by_name,
    decidedAt: r.decided_at,
    decisionRemarks: r.decision_remarks,
    approvedFrom: r.approved_from_m,
    approvedTo: r.approved_to_m,
    approvedRangeLabel: r.approved_from_m !== null ? rangeLabel(r.approved_from_m, r.approved_to_m, a) : null,
    atRisk: r.at_risk,
    atRiskReason: r.at_risk_reason,
    version: r.version,
    lastAction: r.last_action,
    lastActionBy: r.last_action_by_name,
    lastActionAt: r.last_action_at,
    hoursWaiting: hoursWaiting === null ? null : Math.round(hoursWaiting * 10) / 10,
    overdue: hoursWaiting !== null && hoursWaiting > overdueHours,
  };
}

export async function listRfis(
  actor: Actor,
  f: { packageId?: number; layer?: string; status?: string; q?: string; atRisk?: boolean; overdue?: boolean; limit?: number },
) {
  const where: string[] = [];
  const params: unknown[] = [];
  const p = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };
  if (!canSeeAllPackages(actor)) where.push(`r.package_id = ANY(${p(actor.packageIds)})`);
  if (f.packageId) where.push(`r.package_id = ${p(f.packageId)}`);
  if (f.layer) where.push(`l.code = ${p(f.layer.toUpperCase())}`);
  if (f.status) where.push(`r.status = ANY(${p(f.status.toUpperCase().split(','))})`);
  if (f.q) where.push(`(r.rfi_number ILIKE ${p('%' + f.q + '%')} OR r.description ILIKE ${p('%' + f.q + '%')})`);
  if (f.atRisk) where.push(`r.at_risk`);
  const overdueHours = Number(
    (await query(`SELECT value FROM setting WHERE key='overdue_inspection_hours'`))[0]?.value ??
      SETTINGS_DEFAULTS.overdue_inspection_hours,
  );
  const now = clock.now();
  if (f.overdue) {
    where.push(`r.status IN ('SUBMITTED','SCHEDULED') AND r.submitted_at < ${p(new Date(now.getTime() - overdueHours * 3600_000))}`);
  }
  const limit = Math.min(Math.max(f.limit ?? 300, 1), 1000);
  const rows = await query(
    `${RFI_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY r.id DESC LIMIT ${limit}`,
    params,
  );
  const db = reader;
  const out = [];
  for (const r of rows) out.push(rfiDto(r, await pkgCached(db, r.package_id), now, overdueHours));
  return out;
}

async function loadRfiRow(db: Queryable, id: number, forUpdate = false): Promise<any> {
  const row = (
    await db.query(forUpdate ? `SELECT * FROM rfi WHERE id = $1 FOR UPDATE` : `${RFI_SELECT} WHERE r.id = $1`, [id])
  ).rows[0];
  if (!row) throw notFound('RFI');
  return row;
}

export async function getRfi(actor: Actor, id: number) {
  const db = reader;
  const r = await loadRfiRow(db, id);
  assertPackageAccess(actor, r.package_id);
  const pkg = await loadPackage(db, r.package_id);
  const now = clock.now();
  const overdueHours = Number(await getSetting(db, 'overdue_inspection_hours', SETTINGS_DEFAULTS.overdue_inspection_hours));
  const dto = rfiDto(r, pkg, now, overdueHours);

  const revisions = (
    await query(`${RFI_SELECT} WHERE r.package_id = $1 AND r.layer_id = $2 AND r.base_no = $3 ORDER BY r.revision, r.id`, [
      r.package_id,
      r.layer_id,
      r.base_no,
    ])
  ).map((x) => rfiDto(x, pkg, now, overdueHours));

  const stretches = (
    await query(
      `SELECT s.*, rv.reason, rv.lab_reference, u.full_name AS revoked_by_name
         FROM approved_stretch s
         LEFT JOIN revocation rv ON rv.id = s.revocation_id
         LEFT JOIN app_user u ON u.id = rv.revoked_by
        WHERE s.rfi_id = $1 AND (s.revoked_at IS NULL OR s.revocation_id IS NOT NULL)
        ORDER BY s.from_m`,
      [id],
    )
  ).map((s) => ({
    from: s.from_m,
    to: s.to_m,
    label: rangeLabel(s.from_m, s.to_m, pkg.alignment),
    approvedAt: s.approved_at,
    revokedAt: s.revoked_at,
    revokeReason: s.reason,
    labReference: s.lab_reference,
    revokedBy: s.revoked_by_name,
  }));

  const history = await query(
    `SELECT a.id, a.at, a.username, u.full_name, a.action, a.op, a.old_values, a.new_values
       FROM audit_log a LEFT JOIN app_user u ON u.id = a.user_id
      WHERE a.entity = 'rfi' AND a.entity_id = $1
      ORDER BY a.at, a.id`,
    [String(id)],
  );

  const hasChild = revisions.some((x) => x.parentId === id);
  const actions = canAct(actor, r.package_id) ? availableActions(r.status, actor.role).filter((a) => a !== 'resubmit' || !hasChild) : [];
  return {
    ...dto,
    revisions,
    stretches,
    history,
    actions,
    canEditDraft: r.status === 'DRAFT' && actor.role === 'CONTRACTOR' && canAct(actor, r.package_id),
    canDeleteDraft: r.status === 'DRAFT' && !r.is_correction && actor.role === 'CONTRACTOR' && canAct(actor, r.package_id),
    package: { id: pkg.id, code: pkg.code, name: pkg.name, lengthM: pkg.lengthM },
  };
}

function canAct(actor: Actor, packageId: number): boolean {
  return actor.packageIds.includes(packageId);
}

// ---------------------------------------------------------------------------
// Creating and editing drafts
// ---------------------------------------------------------------------------

const CreateSchema = z.object({
  packageId: z.coerce.number().int().positive(),
  layer: z.union([z.string().min(1), z.number().int()]),
  from: z.string().min(1),
  to: z.string().min(1),
  description: z.string().max(2000).default(''),
  submit: z.boolean().default(false),
});

async function nextBaseNo(db: Db, packageId: number, layerId: number): Promise<number> {
  const r = await db.query(
    `INSERT INTO rfi_counter (package_id, layer_id, last_no) VALUES ($1, $2, 1)
     ON CONFLICT (package_id, layer_id) DO UPDATE SET last_no = rfi_counter.last_no + 1
     RETURNING last_no`,
    [packageId, layerId],
  );
  return r.rows[0].last_no;
}

async function nextRevision(db: Db, packageId: number, layerId: number, baseNo: number): Promise<number> {
  const r = await db.query(
    `SELECT COALESCE(MAX(revision), 0) + 1 AS next FROM rfi WHERE package_id = $1 AND layer_id = $2 AND base_no = $3`,
    [packageId, layerId, baseNo],
  );
  return r.rows[0].next;
}

function assertCanActOnPackage(actor: Actor, packageId: number): void {
  assertPackageAccess(actor, packageId);
  if (!actor.packageIds.includes(packageId)) {
    throw new AppError(403, 'FORBIDDEN', 'You are not assigned to this package');
  }
}

export async function createRfi(actor: Actor, body: unknown) {
  requireRole(actor, 'CONTRACTOR');
  const input = CreateSchema.parse(body);
  assertCanActOnPackage(actor, input.packageId);
  const id = await withTx(txCtx(actor, input.submit ? 'rfi.create_and_submit' : 'rfi.create'), async (db) => {
    await lockPackage(db, input.packageId);
    const pkg = await loadPackage(db, input.packageId);
    const layer = await resolveLayer(db, input.layer);
    const range = { from: toPosition(input.from, pkg.alignment), to: toPosition(input.to, pkg.alignment) };
    const bad = checkRange(range, pkg.alignment);
    if (bad.length) throw new AppError(400, bad[0].code, bad[0].message, { violations: bad });
    const now = clock.now();
    const baseNo = await nextBaseNo(db, pkg.id, layer.id);
    const ins = await db.query(
      `INSERT INTO rfi (package_id, layer_id, base_no, revision, rfi_number, from_m, to_m, status, description,
                        created_by, created_at, last_action, last_action_by, last_action_at)
       VALUES ($1,$2,$3,0,$4,$5,$6,'DRAFT',$7,$8,$9,'create',$8,$9) RETURNING id`,
      [pkg.id, layer.id, baseNo, formatRfiNumber(pkg.code, layer.code, baseNo, 0), range.from, range.to, input.description, actor.id, now],
    );
    const newId = ins.rows[0].id;
    if (input.submit) {
      const row = await loadRfiRow(db, newId, true);
      await applyAction(db, actor, row, 'submit', {}, now);
    }
    return newId;
  });
  return getRfi(actor, id);
}

const UpdateSchema = z.object({
  from: z.string().min(1).optional(),
  to: z.string().min(1).optional(),
  description: z.string().max(2000).optional(),
  version: z.coerce.number().int().optional(),
});

export async function updateDraft(actor: Actor, id: number, body: unknown) {
  requireRole(actor, 'CONTRACTOR');
  const input = UpdateSchema.parse(body);
  await withTx(txCtx(actor, 'rfi.edit_draft'), async (db) => {
    const peek = await loadRfiRow(db, id);
    assertCanActOnPackage(actor, peek.package_id);
    await lockPackage(db, peek.package_id);
    const r = await loadRfiRow(db, id, true);
    checkVersion(r, input.version, peek);
    if (r.status !== 'DRAFT') {
      throw new AppError(409, 'INVALID_TRANSITION', `Only a Draft can be edited; this RFI is ${STATUS_LABEL[r.status as RfiStatus]}`);
    }
    const pkg = await loadPackage(db, r.package_id);
    let from = r.from_m;
    let to = r.to_m;
    if (input.from !== undefined) from = toPosition(input.from, pkg.alignment);
    if (input.to !== undefined) to = toPosition(input.to, pkg.alignment);
    if (r.is_correction && (from !== r.from_m || to !== r.to_m)) {
      throw new AppError(409, 'CORRECTION_RANGE_FIXED', 'This revision covers the rejected part of an inspection; its range cannot change');
    }
    const bad = checkRange({ from, to }, pkg.alignment);
    if (bad.length) throw new AppError(400, bad[0].code, bad[0].message, { violations: bad });
    await db.query(
      `UPDATE rfi SET from_m = $2, to_m = $3, description = COALESCE($4, description), version = version + 1,
              last_action = 'edit', last_action_by = $5, last_action_at = $6 WHERE id = $1`,
      [id, from, to, input.description ?? null, actor.id, clock.now()],
    );
  });
  return getRfi(actor, id);
}

export async function deleteDraft(actor: Actor, id: number): Promise<void> {
  requireRole(actor, 'CONTRACTOR');
  await withTx(txCtx(actor, 'rfi.delete_draft'), async (db) => {
    const peek = await loadRfiRow(db, id);
    assertCanActOnPackage(actor, peek.package_id);
    await lockPackage(db, peek.package_id);
    const r = await loadRfiRow(db, id, true);
    if (r.status !== 'DRAFT') throw new AppError(409, 'INVALID_TRANSITION', 'Only a Draft can be deleted');
    if (r.is_correction) throw new AppError(409, 'CORRECTION_REQUIRED', 'A correction from a partial approval cannot be deleted');
    await db.query(`DELETE FROM rfi WHERE id = $1`, [id]);
  });
}

// ---------------------------------------------------------------------------
// Workflow actions
// ---------------------------------------------------------------------------

const ActionBody = z.object({
  version: z.coerce.number().int().optional(),
  inspectionPlannedAt: z.string().optional(),
  notes: z.string().max(4000).optional(),
  remarks: z.string().max(4000).optional(),
  approvedFrom: z.string().optional(),
  approvedTo: z.string().optional(),
  description: z.string().max(2000).optional(),
});
type ActionInput = z.infer<typeof ActionBody>;

const ACTION_PAST: Record<string, string> = {
  create: 'created',
  edit: 'edited',
  submit: 'submitted',
  schedule: 'scheduled',
  inspect: 'recorded the inspection of',
  approve: 'approved',
  reject: 'rejected',
  partly_approve: 'partly approved',
  resubmit: 'resubmitted',
  risk: 'flagged',
};

/**
 * Optimistic concurrency: the client sends the version it was looking at. If
 * someone else changed the RFI in between, refuse with a message that says who
 * did what and when, so the second engineer knows exactly what happened.
 */
function checkVersion(locked: any, clientVersion: number | undefined, withNames: any): void {
  if (clientVersion === undefined || clientVersion === locked.version) return;
  const who = withNames.last_action_by_name ?? 'another user';
  const what = ACTION_PAST[locked.last_action] ?? 'changed';
  const when = locked.last_action_at ? formatIst(new Date(locked.last_action_at)) : 'just now';
  throw new AppError(
    409,
    'STALE',
    `${who} ${what} this RFI at ${when}, while you had it open. Your action was not applied. It is now ${STATUS_LABEL[locked.status as RfiStatus]}.`,
    { currentStatus: locked.status, currentVersion: locked.version },
  );
}

export async function act(actor: Actor, id: number, action: RfiAction, body: unknown) {
  const input = ActionBody.parse(body ?? {});
  const resultId = await withTx(txCtx(actor, `rfi.${action}`), async (db) => {
    const peek = await loadRfiRow(db, id); // with names, for messages and access
    assertPackageAccess(actor, peek.package_id);
    await lockPackage(db, peek.package_id);
    const locked = await loadRfiRow(db, id, true);
    if (!actor.packageIds.includes(locked.package_id)) {
      throw new AppError(403, 'FORBIDDEN', 'You are not assigned to this package');
    }
    // Re-read names after the lock: the row may have changed while we waited.
    const fresh = await loadRfiRow(db, id);
    checkVersion(locked, input.version, fresh);
    // No version sent, but someone else has just done this very action: say so
    // plainly instead of a generic "cannot approve an Approved RFI".
    const t = TRANSITIONS[action];
    if (input.version === undefined && t && locked.status !== t.from && locked.last_action === action && locked.last_action_by !== actor.id) {
      checkVersion(locked, -1, fresh);
    }
    return applyAction(db, actor, locked, action, input, clock.now());
  });
  return getRfi(actor, resultId);
}

async function applyAction(db: Db, actor: Actor, r: any, action: RfiAction, input: ActionInput, now: Date): Promise<number> {
  const to = assertTransition(r.status, action, actor.role);
  const pkg = await loadPackage(db, r.package_id);
  const layers = await loadLayers(db);
  const layer = layers.find((l) => l.id === r.layer_id)!;
  const stamp = async (sets: string, params: unknown[]) => {
    await db.query(
      `UPDATE rfi SET ${sets}, status = $2, version = version + 1, last_action = $3, last_action_by = $4, last_action_at = $5
        WHERE id = $1`,
      [r.id, to, action, actor.id, now, ...params],
    );
  };

  switch (action) {
    case 'submit': {
      const violations = await evaluateRange(db, {
        pkg,
        layer,
        layers,
        range: { from: r.from_m, to: r.to_m },
        excludeRfiId: r.id,
        isRevision: r.revision > 0 || r.is_correction,
        now,
      });
      throwIfViolations(layer, violations);
      await stamp(`submitted_by = $4, submitted_at = $5`, []);
      return r.id;
    }
    case 'schedule': {
      const when = input.inspectionPlannedAt ? new Date(input.inspectionPlannedAt) : null;
      if (!when || Number.isNaN(when.getTime())) {
        throw new AppError(400, 'VALIDATION', 'Choose the date and time of the inspection');
      }
      await stamp(`scheduled_by = $4, scheduled_at = $5, inspection_planned_at = $6`, [when]);
      return r.id;
    }
    case 'inspect': {
      const notes = (input.notes ?? '').trim();
      if (!notes) throw new AppError(400, 'VALIDATION', 'Write what was inspected (inspection notes)');
      await stamp(`inspected_by = $4, inspected_at = $5, inspection_notes = $6`, [notes]);
      return r.id;
    }
    case 'approve': {
      await assertStillBuildable(db, pkg, layers, layer, { from: r.from_m, to: r.to_m }, now);
      await insertStretch(db, r, { from: r.from_m, to: r.to_m }, actor, now);
      await stamp(`decided_by = $4, decided_at = $5, decision_remarks = $6, approved_from_m = from_m, approved_to_m = to_m`, [
        (input.remarks ?? '').trim() || null,
      ]);
      await refreshAtRisk(db, pkg, layers, now);
      return r.id;
    }
    case 'reject': {
      const remarks = (input.remarks ?? '').trim();
      if (!remarks) throw new AppError(400, 'VALIDATION', 'Give the reason for rejection');
      await stamp(`decided_by = $4, decided_at = $5, decision_remarks = $6`, [remarks]);
      return r.id;
    }
    case 'partly_approve': {
      const remarks = (input.remarks ?? '').trim();
      if (!remarks) throw new AppError(400, 'VALIDATION', 'Give the reason the rest of the range is rejected');
      if (!input.approvedFrom || !input.approvedTo) {
        throw new AppError(400, 'VALIDATION', 'Enter the approved part of the range (from and to)');
      }
      const part = { from: toPosition(input.approvedFrom, pkg.alignment), to: toPosition(input.approvedTo, pkg.alignment) };
      if (part.to <= part.from) throw new AppError(400, 'VALIDATION', 'The approved "to" must be after "from"');
      if (part.from < r.from_m || part.to > r.to_m) {
        throw new AppError(
          400,
          'VALIDATION',
          `The approved part must lie inside the RFI range ${rangeLabel(r.from_m, r.to_m, pkg.alignment)}`,
        );
      }
      if (part.from === r.from_m && part.to === r.to_m) {
        throw new AppError(400, 'VALIDATION', 'That is the whole range; use Approve instead');
      }
      await assertStillBuildable(db, pkg, layers, layer, part, now);
      await insertStretch(db, r, part, actor, now);
      await stamp(`decided_by = $4, decided_at = $5, decision_remarks = $6, approved_from_m = $7, approved_to_m = $8`, [
        remarks,
        part.from,
        part.to,
      ]);
      // The rejected part(s) become new revision(s) of the same number, waiting
      // for the contractor to correct the work and submit.
      const rejected = subtract([{ from: r.from_m, to: r.to_m }], [part]);
      for (const piece of rejected) {
        const rev = await nextRevision(db, r.package_id, r.layer_id, r.base_no);
        await db.query(
          `INSERT INTO rfi (package_id, layer_id, base_no, revision, rfi_number, from_m, to_m, status, description,
                            parent_id, is_correction, created_by, created_at, last_action, last_action_by, last_action_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,'DRAFT',$8,$9,TRUE,$10,$11,'create',$10,$11)`,
          [
            r.package_id,
            r.layer_id,
            r.base_no,
            rev,
            formatRfiNumber(pkg.code, layer.code, r.base_no, rev),
            piece.from,
            piece.to,
            `Correction of rejected part ${rangeLabel(piece.from, piece.to, pkg.alignment)}. Engineer's reason: ${remarks}`,
            r.id,
            actor.id,
            now,
          ],
        );
      }
      await refreshAtRisk(db, pkg, layers, now);
      return r.id;
    }
    case 'resubmit': {
      const child = (await db.query(`SELECT rfi_number FROM rfi WHERE parent_id = $1 LIMIT 1`, [r.id])).rows[0];
      if (child) throw new AppError(409, 'ALREADY_RESUBMITTED', `This RFI was already resubmitted as ${child.rfi_number}`);
      const violations = await evaluateRange(db, {
        pkg,
        layer,
        layers,
        range: { from: r.from_m, to: r.to_m },
        isRevision: true,
        now,
      });
      throwIfViolations(layer, violations, 'resubmitted');
      const rev = await nextRevision(db, r.package_id, r.layer_id, r.base_no);
      const ins = await db.query(
        `INSERT INTO rfi (package_id, layer_id, base_no, revision, rfi_number, from_m, to_m, status, description,
                          parent_id, created_by, created_at, submitted_by, submitted_at, last_action, last_action_by, last_action_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'SUBMITTED',$8,$9,$10,$11,$10,$11,'resubmit',$10,$11) RETURNING id`,
        [
          r.package_id,
          r.layer_id,
          r.base_no,
          rev,
          formatRfiNumber(pkg.code, layer.code, r.base_no, rev),
          r.from_m,
          r.to_m,
          (input.description ?? '').trim() || `Resubmission after correction. Earlier rejection: ${r.decision_remarks ?? ''}`,
          r.id,
          actor.id,
          now,
        ],
      );
      await db.query(`UPDATE rfi SET version = version + 1, last_action = 'resubmit', last_action_by = $2, last_action_at = $3 WHERE id = $1`, [
        r.id,
        actor.id,
        now,
      ]);
      return ins.rows[0].id;
    }
  }
  throw new AppError(400, 'UNKNOWN_ACTION', `Unknown action ${action}`);
}

/** At approval time the layer below must still be sound (it may have been revoked since the RFI was raised). */
async function assertStillBuildable(
  db: Db,
  pkg: PackageCtx,
  layers: LayerRec[],
  layer: LayerRec,
  range: Interval,
  now: Date,
): Promise<void> {
  const lower = layerBelow(layers, layer);
  const stretches = await loadStretches(db, pkg.id);
  const cov = coverageByLayer(layers, stretches, now);
  const violations: Violation[] = [];
  if (lower) {
    const missing = subtract([range], cov.get(lower.id)!.sound);
    if (missing.length) {
      violations.push({
        code: 'LAYER_BELOW_NOT_APPROVED',
        message: `${lower.code} not approved on ${missing.map((m) => rangeLabel(m.from, m.to, pkg.alignment)).join(', ')}`,
      });
    }
  }
  const dup = intersect([range], cov.get(layer.id)!.approved);
  if (dup.length) {
    violations.push({
      code: 'OVERLAP',
      message: `${layer.code} is already approved on ${dup.map((m) => rangeLabel(m.from, m.to, pkg.alignment)).join(', ')}`,
    });
  }
  throwIfViolations(layer, violations, 'approved');
}

async function insertStretch(db: Db, r: any, range: Interval, actor: Actor, now: Date): Promise<void> {
  await db.query(
    `INSERT INTO approved_stretch (package_id, layer_id, rfi_id, from_m, to_m, approved_at, approved_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [r.package_id, r.layer_id, r.id, range.from, range.to, now, actor.id],
  );
}

// ---------------------------------------------------------------------------
// Variant B: revoke an approval and flag everything above as "at risk"
// ---------------------------------------------------------------------------

const RevokeSchema = z.object({
  layer: z.union([z.string().min(1), z.number().int()]),
  from: z.string().min(1),
  to: z.string().min(1),
  reason: z.string().trim().min(3, 'Give the reason (for example the failed lab test)').max(2000),
  labReference: z.string().max(200).optional(),
});

/**
 * Recompute the "at risk" flag of every open or approved RFI in the package. An
 * RFI is at risk when the layers below its range are no longer soundly approved.
 * The flag is a stored cache of the computed truth, so it also clears itself
 * when the lower layer is approved again.
 */
export async function refreshAtRisk(db: Db, pkg: PackageCtx, layers: LayerRec[], now: Date): Promise<number[]> {
  const stretches = await loadStretches(db, pkg.id);
  const cov = coverageByLayer(layers, stretches, now);
  const ordered = [...layers].sort((a, b) => a.seq - b.seq);
  const rows = (
    await db.query(
      `SELECT id, layer_id, status, from_m, to_m, at_risk, at_risk_reason FROM rfi
        WHERE package_id = $1 AND status IN ('SUBMITTED','SCHEDULED','INSPECTED','APPROVED','PARTLY_APPROVED')`,
      [pkg.id],
    )
  ).rows;
  const newlyFlagged: number[] = [];
  for (const r of rows) {
    const layer = ordered.find((l) => l.id === r.layer_id)!;
    const lower = layerBelow(ordered, layer);
    if (!lower) continue;
    let checkRanges: Interval[];
    if (r.status === 'APPROVED' || r.status === 'PARTLY_APPROVED') {
      checkRanges = stretches.filter((s) => s.rfiId === r.id && isActive(s, now));
    } else {
      checkRanges = [{ from: r.from_m, to: r.to_m }];
    }
    const unsupported = subtract(checkRanges, cov.get(lower.id)!.sound);
    let reason: string | null = null;
    if (unsupported.length) {
      // Name the lowest layer whose approval is missing there: that is the root cause.
      for (const l of ordered.filter((x) => x.seq < layer.seq)) {
        const gap = subtract(unsupported, cov.get(l.id)!.approved);
        if (gap.length) {
          reason = `${l.code} approval revoked on ${gap.map((g) => rangeLabel(g.from, g.to, pkg.alignment)).join(', ')}`;
          break;
        }
      }
      reason = reason ?? 'Layer below no longer approved';
    }
    const atRisk = unsupported.length > 0;
    if (atRisk !== r.at_risk || reason !== r.at_risk_reason) {
      await db.query(`UPDATE rfi SET at_risk = $2, at_risk_reason = $3 WHERE id = $1`, [r.id, atRisk, reason]);
      if (atRisk && !r.at_risk) newlyFlagged.push(r.id);
    }
  }
  return newlyFlagged;
}

export async function revokeApproval(actor: Actor, packageId: number, body: unknown) {
  requireRole(actor, 'ENGINEER');
  const input = RevokeSchema.parse(body);
  assertCanActOnPackage(actor, packageId);
  return withTx(txCtx(actor, 'stretch.revoke'), async (db) => {
    await lockPackage(db, packageId);
    const now = clock.now();
    const pkg = await loadPackage(db, packageId);
    const layers = await loadLayers(db);
    const layer = await resolveLayer(db, input.layer);
    const range = { from: toPosition(input.from, pkg.alignment), to: toPosition(input.to, pkg.alignment) };
    const bad = checkRange(range, pkg.alignment);
    if (bad.length) throw new AppError(400, bad[0].code, bad[0].message);

    const hits = (
      await db.query(
        `SELECT * FROM approved_stretch
          WHERE package_id = $1 AND layer_id = $2 AND revoked_at IS NULL
            AND int4range(from_m, to_m) && int4range($3, $4)
          ORDER BY from_m FOR UPDATE`,
        [packageId, layer.id, range.from, range.to],
      )
    ).rows;
    if (hits.length === 0) {
      throw new AppError(422, 'NOTHING_TO_REVOKE', `${layer.code} is not approved anywhere on ${rangeLabel(range.from, range.to, pkg.alignment)}`);
    }
    const revokedPieces = intersect([range], hits.map((h: any) => ({ from: h.from_m, to: h.to_m })));
    const rev = (
      await db.query(
        `INSERT INTO revocation (package_id, layer_id, from_m, to_m, reason, lab_reference, revoked_by, revoked_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [packageId, layer.id, revokedPieces[0].from, revokedPieces[revokedPieces.length - 1].to, input.reason, input.labReference ?? null, actor.id, now],
      )
    ).rows[0];

    const revokedRfiIds = new Set<number>();
    for (const h of hits) {
      revokedRfiIds.add(h.rfi_id);
      // Close the original row, then re-create the parts: outside the range stay
      // approved with their original date; inside the range is recorded as revoked.
      await db.query(`UPDATE approved_stretch SET revoked_at = $2 WHERE id = $1`, [h.id, now]);
      const pieces: { from: number; to: number; revoked: boolean }[] = [
        { from: h.from_m, to: Math.min(h.to_m, range.from), revoked: false },
        { from: Math.max(h.from_m, range.from), to: Math.min(h.to_m, range.to), revoked: true },
        { from: Math.max(h.from_m, range.to), to: h.to_m, revoked: false },
      ];
      for (const p of pieces) {
        if (p.to <= p.from) continue;
        await db.query(
          `INSERT INTO approved_stretch (package_id, layer_id, rfi_id, from_m, to_m, approved_at, approved_by,
                                         revoked_at, revocation_id, split_from_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [h.package_id, h.layer_id, h.rfi_id, p.from, p.to, h.approved_at, h.approved_by, p.revoked ? now : null, p.revoked ? rev.id : null, h.id],
        );
      }
    }
    const flagged = await refreshAtRisk(db, pkg, layers, now);
    const affected = flagged.length
      ? (await db.query(`SELECT r.id, r.rfi_number, r.status, l.code AS layer FROM rfi r JOIN layer l ON l.id = r.layer_id WHERE r.id = ANY($1) ORDER BY l.seq, r.from_m`, [flagged])).rows
      : [];
    await db.query(`UPDATE revocation SET affected = $2 WHERE id = $1`, [rev.id, JSON.stringify(affected)]);
    return {
      revocationId: rev.id,
      layer: layer.code,
      revoked: revokedPieces.map((p) => rangeLabel(p.from, p.to, pkg.alignment)),
      revokedRfis: (await db.query(`SELECT rfi_number FROM rfi WHERE id = ANY($1)`, [[...revokedRfiIds]])).rows.map((x: any) => x.rfi_number),
      atRisk: affected.map((a: any) => ({ id: a.id, number: a.rfi_number, status: a.status, layer: a.layer })),
    };
  });
}

export async function listRevocations(actor: Actor, packageId: number) {
  assertPackageAccess(actor, packageId);
  const db = reader;
  const pkg = await loadPackage(db, packageId);
  const rows = await query(
    `SELECT rv.*, l.code AS layer_code, u.full_name FROM revocation rv
       JOIN layer l ON l.id = rv.layer_id JOIN app_user u ON u.id = rv.revoked_by
      WHERE rv.package_id = $1 ORDER BY rv.revoked_at DESC`,
    [packageId],
  );
  return rows.map((r) => ({
    id: r.id,
    layer: r.layer_code,
    range: rangeLabel(r.from_m, r.to_m, pkg.alignment),
    reason: r.reason,
    labReference: r.lab_reference,
    revokedBy: r.full_name,
    revokedAt: r.revoked_at,
    affected: r.affected,
  }));
}

export { covers };
