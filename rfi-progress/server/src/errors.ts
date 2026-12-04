/**
 * A business error that is safe to show to the user. `code` is stable and
 * machine-readable; `message` is a plain sentence; `details` carries data the UI
 * can use (for example the missing stretches of the layer below).
 */
export class AppError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const notFound = (what: string) => new AppError(404, 'NOT_FOUND', `${what} not found`);
export const forbidden = (message = 'You are not allowed to do this') => new AppError(403, 'FORBIDDEN', message);
