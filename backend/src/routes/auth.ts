import { Router } from 'express';
import { ok, unauthorized } from '../errors';
import { validateBody } from '../middleware/validate';
import { auth, type AuthedRequest } from '../middleware/auth';
import { loginSchema, refreshSchema, registerSchema } from '../validation/schemas';
import { login, logout, refresh, register } from '../services/auth';
import type { Store } from '../db/types';

export function authRoutes(store: Store): Router {
  const r = Router();
  r.post('/register', validateBody(registerSchema), async (req, res, next) => {
    try { ok(res, await register(store, req.body.email, req.body.password, req.body.fullName), 201); } catch (e) { next(e); }
  });
  r.post('/login', validateBody(loginSchema), async (req, res, next) => {
    try { ok(res, await login(store, req.body.email, req.body.password)); } catch (e) { next(e); }
  });
  r.post('/refresh', validateBody(refreshSchema), async (req, res, next) => {
    try { ok(res, await refresh(store, req.body.refreshToken)); } catch (e) { next(e); }
  });
  r.post('/logout', validateBody(refreshSchema), async (req, res, next) => {
    try { await logout(store, req.body.refreshToken); ok(res, { loggedOut: true }); } catch (e) { next(e); }
  });
  r.get('/me', auth, async (req: AuthedRequest, res, next) => {
    try {
      const user = await store.findUserById(req.user!.id);
      if (!user) throw unauthorized();
      ok(res, { id: user.id, email: user.email, fullName: user.fullName });
    } catch (e) { next(e); }
  });
  return r;
}
