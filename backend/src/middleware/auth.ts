import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../config';
import { unauthorized } from '../errors';

export interface AuthedUser { id: string; email: string; }
export type AuthedRequest = Request & { user?: AuthedUser };

export function auth(req: AuthedRequest, _res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) { next(unauthorized()); return; }
  try {
    const payload = jwt.verify(header.slice(7), config.jwtAccessSecret) as { sub: string; email: string };
    req.user = { id: payload.sub, email: payload.email };
    next();
  } catch {
    next(unauthorized('Invalid or expired access token'));
  }
}
