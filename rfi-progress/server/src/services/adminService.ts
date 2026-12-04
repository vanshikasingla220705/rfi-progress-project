import { z } from 'zod';
import { clock } from '../clock';
import { config } from '../config';
import { query, reader, withTx } from '../db';
import { Alignment, formatLabel, packageLength, parseLabel, segments } from '../domain/chainage';
import { AppError, notFound } from '../errors';
import { Actor, SETTINGS_DEFAULTS, canSeeAllPackages, loadLayers, requireRole } from './context';
import { hashPassword } from './authService';
import { clearPackageCache } from './rfiService';

const ctx = (actor: Actor, action: string) => ({ userId: actor.id, username: actor.username, action, now: clock.now() });

// ----- packages -----------------------------------------------------------

export async function listPackages(actor: Actor) {
  const rows = await query(
    `SELECT p.*, c.name AS contractor_name,
            (SELECT COUNT(*) FROM rfi r WHERE r.package_id = p.id) AS rfi_count,
            COALESCE((SELECT json_agg(json_build_object('backM', e.back_m, 'aheadM', e.ahead_m, 'note', e.note) ORDER BY e.back_m)
                        FROM chainage_equation e WHERE e.package_id = p.id), '[]') AS equations
       FROM package p LEFT JOIN company c ON c.id = p.contractor_company_id
      ${canSeeAllPackages(actor) ? '' : 'WHERE p.id = ANY($1)'}
      ORDER BY p.code`,
    canSeeAllPackages(actor) ? [] : [actor.packageIds],
  );
  return rows.map((p) => {
    const alignment: Alignment = { startM: p.start_m, endM: p.end_m, equations: p.equations };
    return {
      id: p.id,
      code: p.code,
      name: p.name,
      startLabel: formatLabel(p.start_m),
      endLabel: formatLabel(p.end_m),
      lengthM: packageLength(alignment),
      contractorCompanyId: p.contractor_company_id,
      contractorName: p.contractor_name,
      rfiCount: p.rfi_count,
      equations: p.equations.map((e: any) => ({ back: formatLabel(e.backM), ahead: formatLabel(e.aheadM), note: e.note })),
      segments: segments(alignment),
    };
  });
}

const PackageSchema = z.object({
  code: z.string().trim().regex(/^[A-Z0-9-]{2,12}$/, 'Code: 2-12 capital letters, digits or dashes'),
  name: z.string().trim().min(2).max(120),
  start: z.string().default('0+000'),
  end: z.string().default('20+000'),
  contractorCompanyId: z.coerce.number().int().positive().nullable().optional(),
  equations: z.array(z.object({ back: z.string(), ahead: z.string(), note: z.string().optional() })).default([]),
});

function buildAlignment(input: { start: string; end: string; equations: { back: string; ahead: string }[] }): Alignment {
  const a: Alignment = {
    startM: parseLabel(input.start).m,
    endM: parseLabel(input.end).m,
    equations: input.equations.map((e) => ({ backM: parseLabel(e.back).m, aheadM: parseLabel(e.ahead).m })),
  };
  segments(a); // throws a readable error if the equations are out of order
  return a;
}

export async function createPackage(actor: Actor, body: unknown) {
  requireRole(actor, 'ADMIN');
  const input = PackageSchema.parse(body);
  const a = buildAlignment(input);
  const id = await withTx(ctx(actor, 'package.create'), async (db) => {
    const exists = (await db.query(`SELECT 1 FROM package WHERE code = $1`, [input.code])).rows[0];
    if (exists) throw new AppError(409, 'DUPLICATE', `Package ${input.code} already exists`);
    const p = (
      await db.query(`INSERT INTO package (code, name, start_m, end_m, contractor_company_id) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [
        input.code,
        input.name,
        a.startM,
        a.endM,
        input.contractorCompanyId ?? null,
      ])
    ).rows[0];
    for (const [i, e] of a.equations.entries()) {
      await db.query(`INSERT INTO chainage_equation (package_id, back_m, ahead_m, note) VALUES ($1,$2,$3,$4)`, [
        p.id,
        e.backM,
        e.aheadM,
        input.equations[i].note ?? null,
      ]);
    }
    return p.id;
  });
  clearPackageCache();
  return (await listPackages(actor)).find((p) => p.id === id);
}

export async function updatePackage(actor: Actor, id: number, body: unknown) {
  requireRole(actor, 'ADMIN');
  const input = PackageSchema.partial().parse(body);
  await withTx(ctx(actor, 'package.update'), async (db) => {
    const p = (await db.query(`SELECT * FROM package WHERE id = $1 FOR UPDATE`, [id])).rows[0];
    if (!p) throw notFound('Package');
    const rfiCount = (await db.query(`SELECT COUNT(*)::int AS n FROM rfi WHERE package_id = $1`, [id])).rows[0].n;
    const geometryChange = input.start !== undefined || input.end !== undefined || input.equations !== undefined;
    if (geometryChange && rfiCount > 0) {
      throw new AppError(409, 'HAS_RFIS', 'Chainage limits and equations cannot change once RFIs exist on the package');
    }
    await db.query(`UPDATE package SET name = COALESCE($2, name), contractor_company_id = COALESCE($3, contractor_company_id) WHERE id = $1`, [
      id,
      input.name ?? null,
      input.contractorCompanyId ?? null,
    ]);
    if (geometryChange) {
      const a = buildAlignment({
        start: input.start ?? formatLabel(p.start_m),
        end: input.end ?? formatLabel(p.end_m),
        equations: input.equations ?? [],
      });
      await db.query(`UPDATE package SET start_m = $2, end_m = $3 WHERE id = $1`, [id, a.startM, a.endM]);
      if (input.equations !== undefined) {
        await db.query(`DELETE FROM chainage_equation WHERE package_id = $1`, [id]);
        for (const [i, e] of a.equations.entries()) {
          await db.query(`INSERT INTO chainage_equation (package_id, back_m, ahead_m, note) VALUES ($1,$2,$3,$4)`, [
            id,
            e.backM,
            e.aheadM,
            input.equations[i].note ?? null,
          ]);
        }
      }
    }
  });
  clearPackageCache();
  return (await listPackages(actor)).find((p) => p.id === id);
}

// ----- layers -------------------------------------------------------------

export async function listLayers() {
  return loadLayers(reader);
}

const LayerUpdate = z.object({
  name: z.string().trim().min(2).max(60).optional(),
  curingHours: z.coerce.number().int().min(0).max(24 * 60).optional(),
});

export async function updateLayer(actor: Actor, id: number, body: unknown) {
  requireRole(actor, 'ADMIN');
  const input = LayerUpdate.parse(body);
  await withTx(ctx(actor, 'layer.update'), async (db) => {
    const r = await db.query(`UPDATE layer SET name = COALESCE($2, name), curing_hours = COALESCE($3, curing_hours) WHERE id = $1`, [
      id,
      input.name ?? null,
      input.curingHours ?? null,
    ]);
    if (r.rowCount === 0) throw notFound('Layer');
  });
  return listLayers();
}

const LayerOrder = z.object({ order: z.array(z.string()).min(2) });

/** Change the bottom-to-top order of layers. Only allowed before any RFI exists. */
export async function reorderLayers(actor: Actor, body: unknown) {
  requireRole(actor, 'ADMIN');
  const { order } = LayerOrder.parse(body);
  await withTx(ctx(actor, 'layer.reorder'), async (db) => {
    const n = (await db.query(`SELECT COUNT(*)::int AS n FROM rfi`)).rows[0].n;
    if (n > 0) throw new AppError(409, 'HAS_RFIS', 'The layer order cannot change once RFIs exist');
    const layers = (await db.query(`SELECT id, code FROM layer`)).rows;
    if (order.length !== layers.length || !layers.every((l: any) => order.includes(l.code))) {
      throw new AppError(400, 'VALIDATION', 'List every layer code exactly once');
    }
    await db.query(`UPDATE layer SET seq = seq + 1000`);
    for (const [i, code] of order.entries()) await db.query(`UPDATE layer SET seq = $2 WHERE code = $1`, [code, i + 1]);
  });
  return listLayers();
}

// ----- users and companies -------------------------------------------------

export async function listCompanies() {
  return query(`SELECT id, name FROM company ORDER BY name`);
}

export async function createCompany(actor: Actor, body: unknown) {
  requireRole(actor, 'ADMIN');
  const { name } = z.object({ name: z.string().trim().min(2).max(120) }).parse(body);
  return withTx(ctx(actor, 'company.create'), async (db) => {
    const r = await db.query(`INSERT INTO company (name) VALUES ($1) ON CONFLICT (name) DO NOTHING RETURNING id, name`, [name]);
    if (!r.rows[0]) throw new AppError(409, 'DUPLICATE', 'That company already exists');
    return r.rows[0];
  });
}

export async function listUsers(actor: Actor) {
  requireRole(actor, 'ADMIN');
  return query(
    `SELECT u.id, u.username, u.full_name AS "fullName", u.role, u.active, u.company_id AS "companyId", c.name AS "companyName",
            COALESCE(array_agg(p.code ORDER BY p.code) FILTER (WHERE p.id IS NOT NULL), '{}') AS packages,
            COALESCE(array_agg(p.id ORDER BY p.code) FILTER (WHERE p.id IS NOT NULL), '{}') AS "packageIds"
       FROM app_user u
       LEFT JOIN company c ON c.id = u.company_id
       LEFT JOIN user_package up ON up.user_id = u.id
       LEFT JOIN package p ON p.id = up.package_id
      GROUP BY u.id, c.name ORDER BY u.role, u.username`,
  );
}

const UserSchema = z.object({
  username: z.string().trim().regex(/^[a-z0-9._-]{3,30}$/, 'Username: 3-30 lower-case letters, digits, dot, dash or underscore'),
  fullName: z.string().trim().min(2).max(120),
  role: z.enum(['ADMIN', 'CONTRACTOR', 'ENGINEER', 'PM']),
  companyId: z.coerce.number().int().positive().nullable().optional(),
  packageIds: z.array(z.coerce.number().int().positive()).default([]),
  password: z.string().min(8, 'Password: at least 8 characters').max(100).optional(),
  active: z.boolean().optional(),
});

async function setPackages(db: any, userId: number, role: string, companyId: number | null, packageIds: number[]) {
  if (role === 'CONTRACTOR' && packageIds.length) {
    // A contractor may only be linked to packages their company holds.
    const wrong = (
      await db.query(`SELECT code FROM package WHERE id = ANY($1) AND contractor_company_id IS DISTINCT FROM $2`, [packageIds, companyId])
    ).rows;
    if (wrong.length) {
      throw new AppError(400, 'VALIDATION', `The contractor's company does not hold package ${wrong.map((w: any) => w.code).join(', ')}`);
    }
  }
  await db.query(`DELETE FROM user_package WHERE user_id = $1`, [userId]);
  for (const p of packageIds) await db.query(`INSERT INTO user_package (user_id, package_id) VALUES ($1,$2)`, [userId, p]);
}

export async function createUser(actor: Actor, body: unknown) {
  requireRole(actor, 'ADMIN');
  const input = UserSchema.parse(body);
  if (!input.password) throw new AppError(400, 'VALIDATION', 'Set an initial password');
  if (input.role === 'CONTRACTOR' && !input.companyId) throw new AppError(400, 'VALIDATION', 'A contractor must belong to a company');
  const hash = await hashPassword(input.password);
  await withTx(ctx(actor, 'user.create'), async (db) => {
    const dup = (await db.query(`SELECT 1 FROM app_user WHERE lower(username) = lower($1)`, [input.username])).rows[0];
    if (dup) throw new AppError(409, 'DUPLICATE', 'That username is taken');
    const u = (
      await db.query(`INSERT INTO app_user (username, full_name, role, company_id, password_hash) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [
        input.username,
        input.fullName,
        input.role,
        input.role === 'CONTRACTOR' ? input.companyId : input.companyId ?? null,
        hash,
      ])
    ).rows[0];
    await setPackages(db, u.id, input.role, input.companyId ?? null, input.packageIds);
  });
  return listUsers(actor);
}

export async function updateUser(actor: Actor, id: number, body: unknown) {
  requireRole(actor, 'ADMIN');
  const input = UserSchema.partial().parse(body);
  if (id === actor.id && input.active === false) throw new AppError(400, 'VALIDATION', 'You cannot deactivate yourself');
  const hash = input.password ? await hashPassword(input.password) : null;
  await withTx(ctx(actor, 'user.update'), async (db) => {
    const u = (await db.query(`SELECT * FROM app_user WHERE id = $1 FOR UPDATE`, [id])).rows[0];
    if (!u) throw notFound('User');
    const role = input.role ?? u.role;
    const companyId = input.companyId !== undefined ? input.companyId : u.company_id;
    if (role === 'CONTRACTOR' && !companyId) throw new AppError(400, 'VALIDATION', 'A contractor must belong to a company');
    await db.query(
      `UPDATE app_user SET full_name = COALESCE($2, full_name), role = $3, company_id = $4,
              active = COALESCE($5, active), password_hash = COALESCE($6, password_hash) WHERE id = $1`,
      [id, input.fullName ?? null, role, companyId, input.active ?? null, hash],
    );
    if (input.packageIds) await setPackages(db, id, role, companyId, input.packageIds);
  });
  return listUsers(actor);
}

// ----- settings and test clock --------------------------------------------

export async function getSettings() {
  const rows = await query(`SELECT key, value FROM setting`);
  const out: Record<string, unknown> = { ...SETTINGS_DEFAULTS };
  for (const r of rows) out[r.key] = r.value;
  delete out.test_clock_offset_ms;
  return out;
}

const SettingsSchema = z.object({
  min_rfi_length_m: z.coerce.number().int().min(0).max(5000).optional(),
  overdue_inspection_hours: z.coerce.number().int().min(1).max(24 * 30).optional(),
  stuck_after_days: z.coerce.number().int().min(1).max(365).optional(),
});

export async function updateSettings(actor: Actor, body: unknown) {
  requireRole(actor, 'ADMIN');
  const input = SettingsSchema.parse(body);
  await withTx(ctx(actor, 'settings.update'), async (db) => {
    for (const [k, v] of Object.entries(input)) {
      if (v === undefined) continue;
      await db.query(`INSERT INTO setting (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [
        k,
        JSON.stringify(v),
      ]);
    }
  });
  return getSettings();
}

export function clockState() {
  return { enabled: config.testClock, now: clock.now(), offsetMs: clock.offsetMs() };
}

export async function setClock(actor: Actor, body: unknown) {
  requireRole(actor, 'ADMIN');
  if (!config.testClock) throw new AppError(403, 'DISABLED', 'The test clock is switched off on this server');
  const input = z
    .object({ now: z.string().optional(), addHours: z.coerce.number().optional(), reset: z.boolean().optional() })
    .parse(body);
  if (input.reset) clock.reset();
  else if (input.now) {
    const d = new Date(input.now);
    if (Number.isNaN(d.getTime())) throw new AppError(400, 'VALIDATION', 'Not a date');
    clock.setNow(d);
  } else if (input.addHours) clock.setOffset(clock.offsetMs() + input.addHours * 3600_000);
  await withTx(ctx(actor, 'clock.set'), async (db) => {
    await db.query(`INSERT INTO setting (key, value) VALUES ('test_clock_offset_ms', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [
      JSON.stringify(clock.offsetMs()),
    ]);
  });
  return clockState();
}

export async function restoreClock() {
  if (!config.testClock) return;
  const row = (await query(`SELECT value FROM setting WHERE key = 'test_clock_offset_ms'`))[0];
  if (row) clock.setOffset(Number(row.value));
}

// ----- audit trail --------------------------------------------------------

export async function listAudit(actor: Actor, f: { entity?: string; entityId?: string; user?: string; action?: string; limit?: number; before?: number }) {
  requireRole(actor, 'ADMIN', 'PM');
  const where: string[] = [];
  const params: unknown[] = [];
  const p = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };
  if (f.entity) where.push(`a.entity = ${p(f.entity)}`);
  if (f.entityId) where.push(`a.entity_id = ${p(f.entityId)}`);
  if (f.user) where.push(`a.username ILIKE ${p('%' + f.user + '%')}`);
  if (f.action) where.push(`a.action ILIKE ${p('%' + f.action + '%')}`);
  if (f.before) where.push(`a.id < ${p(f.before)}`);
  const limit = Math.min(Math.max(f.limit ?? 100, 1), 500);
  return query(
    `SELECT a.id, a.at, a.username, u.full_name AS "fullName", a.action, a.entity, a.entity_id AS "entityId", a.op,
            a.old_values AS "oldValues", a.new_values AS "newValues"
       FROM audit_log a LEFT JOIN app_user u ON u.id = a.user_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY a.id DESC LIMIT ${limit}`,
    params,
  );
}
