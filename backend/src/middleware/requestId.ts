import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

/** Attach a requestId to every request; echo it in the response header for tracing. */
export function requestId(req: Request, res: Response, next: NextFunction): void {
  const id = (req.headers['x-request-id'] as string) || randomUUID();
  res.locals.requestId = id;
  res.setHeader('X-Request-Id', id);
  (req as Request & { requestId: string }).requestId = id;
  next();
}

/** Structured JSON access log (single line per request). */
export function accessLog(req: Request, res: Response, next: NextFunction): void {
  const start = Date.now();
  res.on('finish', () => {
    console.log(JSON.stringify({
      level: 'info', requestId: res.locals.requestId, method: req.method,
      path: req.path, status: res.statusCode, durationMs: Date.now() - start,
    }));
  });
  next();
}
