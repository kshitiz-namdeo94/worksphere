import type { NextFunction, Request, Response } from 'express';

/** Consistent API error. Controllers/services throw this; the handler renders it. */
export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export const badRequest = (msg: string, details?: unknown) =>
  new ApiError(400, 'VALIDATION_ERROR', msg, details);
export const unauthorized = (msg = 'Authentication required') =>
  new ApiError(401, 'UNAUTHORIZED', msg);
export const forbidden = (msg = 'You do not have access to this resource') =>
  new ApiError(403, 'FORBIDDEN', msg);
export const notFound = (msg = 'Resource not found') =>
  new ApiError(404, 'NOT_FOUND', msg);
export const conflict = (code: string, msg: string) => new ApiError(409, code, msg);

export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  const requestId = (res.locals as { requestId?: string }).requestId;
  if (err instanceof ApiError) {
    res.status(err.status).json({
      success: false,
      error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) },
    });
    return;
  }
  // Never leak stack traces or internals to clients.
  console.error(JSON.stringify({ level: 'error', requestId, message: 'Unhandled error', error: String(err) }));
  res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Something went wrong' } });
}

export function ok<T>(res: Response, data: T, status = 200, pagination?: unknown): void {
  res.status(status).json({ success: true, data, ...(pagination ? { pagination } : {}) });
}
