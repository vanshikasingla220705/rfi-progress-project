import { NextFunction, Request, Response } from 'express';
import { AppError } from '../errors';
import { Actor } from '../services/context';
import { SESSION_COOKIE, loadActor, verifyToken } from '../services/authService';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      actor?: Actor;
    }
  }
}

/** Accepts the session cookie (browser) or "Authorization: Bearer <token>" (API clients, tests). */
export async function authenticate(req: Request, _res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  const token = header?.startsWith('Bearer ') ? header.slice(7) : req.cookies?.[SESSION_COOKIE];
  const userId = token ? verifyToken(token) : null;
  if (!userId) return next(new AppError(401, 'NOT_SIGNED_IN', 'Please sign in'));
  const actor = await loadActor(userId);
  if (!actor) return next(new AppError(401, 'NOT_SIGNED_IN', 'Your account is not active'));
  req.actor = actor;
  next();
}

/**
 * CSRF protection: every state-changing API call must be JSON. A cross-site HTML
 * form cannot send application/json, and the cookie is SameSite=Lax.
 */
export function requireJson(req: Request, _res: Response, next: NextFunction) {
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && req.headers['content-length'] !== '0') {
    if (!req.is('application/json') && req.method !== 'DELETE') {
      return next(new AppError(415, 'JSON_REQUIRED', 'Send the request body as application/json'));
    }
  }
  next();
}
