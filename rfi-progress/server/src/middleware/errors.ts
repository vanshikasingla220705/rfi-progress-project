import { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { AppError } from '../errors';

/** Turn every error into a JSON body { error: { code, message, details } }. Never leak stack traces. */
export function errorHandler(err: any, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof AppError) {
    return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
  }
  if (err instanceof ZodError) {
    const first = err.issues[0];
    const field = first?.path?.join('.') || 'input';
    return res.status(400).json({
      error: { code: 'VALIDATION', message: `${field}: ${first?.message ?? 'invalid'}`, details: err.issues },
    });
  }
  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: { code: 'BAD_JSON', message: 'The request body is not valid JSON' } });
  }
  // Database safety nets (the application checks normally catch these first).
  if (err?.code === '23P01') {
    return res.status(409).json({ error: { code: 'OVERLAP', message: 'This range overlaps another open or approved RFI of the same layer' } });
  }
  if (err?.code === '23505') {
    return res.status(409).json({ error: { code: 'DUPLICATE', message: 'That record already exists' } });
  }
  // eslint-disable-next-line no-console
  console.error(err);
  return res.status(500).json({ error: { code: 'SERVER_ERROR', message: 'Something went wrong on the server. Please try again.' } });
}
