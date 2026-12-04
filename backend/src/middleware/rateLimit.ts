import type { NextFunction, Request, Response } from 'express';
import { ApiError } from '../errors';

export interface RateLimitOptions {
  /** Length of one fixed window, in milliseconds. */
  windowMs: number;
  /** Max requests per key per window. */
  max: number;
  /** Defaults to the client IP. */
  keyGenerator?: (req: Request) => string;
}

interface Bucket { count: number; resetAt: number; }

/**
 * Fixed-window, in-memory rate limiter (no Redis dependency — the same
 * interface works for the local in-memory run and for a single API process;
 * a multi-process deployment should move this state to Redis in Step 7).
 * Each createApp() call gets its own buckets, so tests are isolated.
 * When the limit is hit the response is 429 in the standard error format:
 * { success:false, error:{ code:'RATE_LIMITED', message } }.
 */
export function createRateLimiter(options: RateLimitOptions) {
  const buckets = new Map<string, Bucket>();
  const keyFor = options.keyGenerator ?? ((req: Request) => req.ip ?? 'unknown');
  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    const key = keyFor(req);
    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + options.windowMs };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    res.setHeader('X-RateLimit-Limit', String(options.max));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, options.max - bucket.count)));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(bucket.resetAt / 1000)));
    if (bucket.count > options.max) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil((bucket.resetAt - now) / 1000))));
      next(new ApiError(429, 'RATE_LIMITED', 'Too many requests, try again later'));
      return;
    }
    next();
  };
}

/** Stricter limiter for login/register/refresh: slows credential guessing. */
export function authRateLimiter(max = 20, windowMs = 15 * 60 * 1000): ReturnType<typeof createRateLimiter> {
  return createRateLimiter({ windowMs, max, keyGenerator: (req) => `auth:${req.ip ?? 'unknown'}` });
}

/** API-wide limiter for authenticated /api/v1 routes. */
export function apiRateLimiter(max = 300, windowMs = 15 * 60 * 1000): ReturnType<typeof createRateLimiter> {
  return createRateLimiter({ windowMs, max, keyGenerator: (req) => `api:${req.ip ?? 'unknown'}` });
}
