import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { config } from '../config';
import { query } from '../db';
import { AppError } from '../errors';
import { Actor } from './context';

export const SESSION_COOKIE = 'rfi_session';
const SESSION_HOURS = 10;

export async function loadActor(userId: number): Promise<Actor | null> {
  const u = (
    await query(
      `SELECT u.id, u.username, u.full_name, u.role, u.company_id, u.active, c.name AS company_name,
              COALESCE(array_agg(up.package_id) FILTER (WHERE up.package_id IS NOT NULL), '{}') AS package_ids
         FROM app_user u
         LEFT JOIN company c ON c.id = u.company_id
         LEFT JOIN user_package up ON up.user_id = u.id
        WHERE u.id = $1
        GROUP BY u.id, c.name`,
      [userId],
    )
  )[0];
  if (!u || !u.active) return null;
  return {
    id: u.id,
    username: u.username,
    fullName: u.full_name,
    role: u.role,
    companyId: u.company_id,
    companyName: u.company_name,
    packageIds: u.package_ids.map(Number),
  };
}

export async function login(username: string, password: string): Promise<{ token: string; actor: Actor }> {
  const u = (await query(`SELECT id, password_hash, active FROM app_user WHERE lower(username) = lower($1)`, [String(username ?? '')]))[0];
  // Compare even when the user does not exist, so timing does not reveal valid usernames.
  const ok = await bcrypt.compare(String(password ?? ''), u?.password_hash ?? '$2a$10$invalidinvalidinvalidinvalidinvalidinvalidinvalidinva');
  if (!u || !ok || !u.active) throw new AppError(401, 'BAD_LOGIN', 'Wrong username or password');
  const actor = (await loadActor(u.id))!;
  const token = jwt.sign({ sub: String(u.id) }, config.jwtSecret, { expiresIn: `${SESSION_HOURS}h` });
  return { token, actor };
}

export function verifyToken(token: string): number | null {
  try {
    const payload = jwt.verify(token, config.jwtSecret) as { sub: string };
    return Number(payload.sub);
  } catch {
    return null;
  }
}

export const sessionCookieOptions = () => ({
  httpOnly: true,
  sameSite: 'lax' as const,
  secure: config.cookieSecure,
  maxAge: SESSION_HOURS * 3600_000,
  path: '/',
});

export function hashPassword(pw: string): Promise<string> {
  return bcrypt.hash(pw, 10);
}
