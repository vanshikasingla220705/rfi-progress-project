import { Alignment, packageLength } from '../domain/chainage';
import { LayerRec } from '../domain/rules';
import { Role } from '../domain/stateMachine';
import { StretchHistoryRec } from '../domain/progress';
import { Db } from '../db';
import { AppError, forbidden, notFound } from '../errors';

export interface Actor {
  id: number;
  username: string;
  fullName: string;
  role: Role;
  companyId: number | null;
  companyName: string | null;
  packageIds: number[];
}

export interface PackageCtx {
  id: number;
  code: string;
  name: string;
  alignment: Alignment;
  lengthM: number;
  contractorCompanyId: number | null;
}

type Queryable = Pick<Db, 'query'>;

export function canSeeAllPackages(actor: Actor): boolean {
  return actor.role === 'ADMIN' || actor.role === 'PM';
}

export function assertPackageAccess(actor: Actor, packageId: number): void {
  if (canSeeAllPackages(actor)) return;
  if (!actor.packageIds.includes(packageId)) {
    // 404 rather than 403, so a contractor cannot even learn that the package exists.
    throw notFound('Package');
  }
}

export function requireRole(actor: Actor, ...roles: Role[]): void {
  if (!roles.includes(actor.role)) {
    throw forbidden(`This needs the ${roles.map((r) => r.toLowerCase()).join(' or ')} role`);
  }
}

export async function loadPackage(db: Queryable, packageId: number): Promise<PackageCtx> {
  const p = (await db.query(`SELECT * FROM package WHERE id = $1`, [packageId])).rows[0];
  if (!p) throw notFound('Package');
  const eqs = (
    await db.query(`SELECT back_m, ahead_m FROM chainage_equation WHERE package_id = $1 ORDER BY back_m`, [packageId])
  ).rows;
  const alignment: Alignment = {
    startM: p.start_m,
    endM: p.end_m,
    equations: eqs.map((e: any) => ({ backM: e.back_m, aheadM: e.ahead_m })),
  };
  return {
    id: p.id,
    code: p.code,
    name: p.name,
    alignment,
    lengthM: packageLength(alignment),
    contractorCompanyId: p.contractor_company_id,
  };
}

export async function loadLayers(db: Queryable): Promise<LayerRec[]> {
  const rows = (await db.query(`SELECT id, code, name, seq, curing_hours FROM layer ORDER BY seq`)).rows;
  return rows.map((r: any) => ({ id: r.id, code: r.code, name: r.name, seq: r.seq, curingHours: r.curing_hours }));
}

export async function resolveLayer(db: Queryable, idOrCode: number | string): Promise<LayerRec> {
  const layers = await loadLayers(db);
  const l = layers.find((x) => x.id === Number(idOrCode) || x.code === String(idOrCode).toUpperCase());
  if (!l) throw new AppError(400, 'UNKNOWN_LAYER', `Unknown layer "${idOrCode}"`);
  return l;
}

export function layerBelow(layers: LayerRec[], layer: LayerRec): LayerRec | null {
  const below = layers.filter((l) => l.seq < layer.seq).sort((a, b) => b.seq - a.seq);
  return below[0] ?? null;
}

export function layerAbove(layers: LayerRec[], layer: LayerRec): LayerRec | null {
  const above = layers.filter((l) => l.seq > layer.seq).sort((a, b) => a.seq - b.seq);
  return above[0] ?? null;
}

export interface StretchRow extends StretchHistoryRec {
  id: number;
  rfiId: number;
  rfiNumber: string;
  revocationId: number | null;
}

/** Every approved stretch of a package (active and revoked), for any "as on" date. */
export async function loadStretches(db: Queryable, packageId: number): Promise<StretchRow[]> {
  const rows = (
    await db.query(
      `SELECT s.id, s.layer_id, s.from_m, s.to_m, s.approved_at, s.revoked_at, s.rfi_id, s.revocation_id, r.rfi_number
         FROM approved_stretch s JOIN rfi r ON r.id = s.rfi_id
        WHERE s.package_id = $1
        ORDER BY s.layer_id, s.from_m`,
      [packageId],
    )
  ).rows;
  return rows.map((r: any) => ({
    id: r.id,
    layerId: r.layer_id,
    from: r.from_m,
    to: r.to_m,
    approvedAt: r.approved_at,
    revokedAt: r.revoked_at,
    rfiId: r.rfi_id,
    rfiNumber: r.rfi_number,
    revocationId: r.revocation_id,
  }));
}

export async function getSetting<T>(db: Queryable, key: string, fallback: T): Promise<T> {
  const row = (await db.query(`SELECT value FROM setting WHERE key = $1`, [key])).rows[0];
  return row ? (row.value as T) : fallback;
}

export const SETTINGS_DEFAULTS = {
  min_rfi_length_m: 100, // Variant D (0 switches it off)
  overdue_inspection_hours: 48,
  stuck_after_days: 30,
};
