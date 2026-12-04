import { randomBytes, createHash, randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { config } from '../config';
import { unauthorized } from '../errors';
import type { Store } from '../db/types';

export interface Tokens { accessToken: string; refreshToken: string; user: { id: string; email: string; fullName: string } }

function signAccess(userId: string, email: string): string {
  return jwt.sign({ sub: userId, email }, config.jwtAccessSecret, { expiresIn: '15m' });
}
function hashToken(token: string): string { return createHash('sha256').update(token).digest('hex'); }

export async function issueTokens(store: Store, user: { id: string; email: string; fullName: string }, familyId: string = randomUUID()): Promise<Tokens> {
  const refreshToken = randomBytes(32).toString('hex');
  await store.storeRefreshToken({ userId: user.id, tokenHash: hashToken(refreshToken), familyId, expiresAt: Date.now() + 7 * 24 * 60 * 60 * 1000, revoked: false });
  return { accessToken: signAccess(user.id, user.email), refreshToken, user: { id: user.id, email: user.email, fullName: user.fullName } };
}

export async function register(store: Store, email: string, password: string, fullName: string): Promise<Tokens> {
  const passwordHash = await bcrypt.hash(password, 10);
  const user = await store.createUser(email, passwordHash, fullName);
  return issueTokens(store, user);
}

export async function login(store: Store, email: string, password: string): Promise<Tokens> {
  const user = await store.findUserByEmail(email);
  if (!user || !(await bcrypt.compare(password, user.passwordHash))) throw unauthorized('Invalid email or password');
  return issueTokens(store, user);
}

/**
 * Refresh-token rotation with reuse detection (Assessment 04):
 * the presented token is revoked and a new pair is issued in the SAME
 * family. Presenting an already-revoked token means the token was stolen
 * or replayed — the WHOLE family is revoked at once, the event is logged,
 * and the caller gets 401. That also invalidates the token the attacker
 * (or the legitimate user, after a theft) obtained by rotating it.
 */
export async function refresh(store: Store, presented: string): Promise<Tokens> {
  const record = await store.findRefreshToken(hashToken(presented));
  if (!record || record.expiresAt < Date.now()) throw unauthorized('Invalid or expired refresh token');
  if (record.revoked) {
    await store.revokeRefreshTokenFamily(record.familyId);
    console.log(JSON.stringify({ level: 'warn', event: 'refresh_token_reuse', userId: record.userId, familyId: record.familyId }));
    throw unauthorized('Refresh token reuse detected; all tokens for this session were revoked');
  }
  await store.revokeRefreshToken(hashToken(presented));
  const user = await store.findUserById(record.userId);
  if (!user) throw unauthorized('Invalid or expired refresh token');
  return issueTokens(store, user, record.familyId);
}

export async function logout(store: Store, presented: string): Promise<void> {
  await store.revokeRefreshToken(hashToken(presented));
}
