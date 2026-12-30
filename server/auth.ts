import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import { db } from './db.ts';

export type UserRole = 'admin' | 'viewer';

export interface AuthUser {
  id: number;
  username: string;
  displayName: string;
  role: UserRole;
  isActive: boolean;
}

export interface AuthenticatedRequest extends Request {
  user?: AuthUser;
  sessionTokenHash?: string;
}

interface UserRow {
  id: number;
  username: string;
  display_name: string;
  password_hash: string;
  role: UserRole;
  is_active: number;
  created_at: string;
}

interface SessionUserRow {
  token_hash: string;
  expires_at: string;
  id: number;
  username: string;
  display_name: string;
  role: UserRole;
  is_active: number;
}

const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') {
    return false;
  }
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) {
    return false;
  }
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) {
    return false;
  }
  return crypto.timingSafeEqual(derived, expected);
}

export function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function ensureSeededAdminFromEnv(): void {
  const envPasscode = process.env.ADMIN_PASSCODE?.trim();
  if (!envPasscode) {
    return;
  }

  const adminUsername = (process.env.ADMIN_USERNAME?.trim() || 'admin').toLowerCase();
  const nowIso = new Date().toISOString();
  const existing = db
    .prepare('SELECT id, password_hash FROM users WHERE LOWER(username) = LOWER(?)')
    .get(adminUsername) as { id: number; password_hash: string } | undefined;

  if (!existing) {
    db.prepare(
      `INSERT INTO users (username, display_name, password_hash, role, is_active, created_at)
       VALUES (?, ?, ?, 'admin', 1, ?)`
    ).run(adminUsername, 'Administrator', hashPassword(envPasscode), nowIso);
  } else if (!verifyPassword(envPasscode, existing.password_hash)) {
    db.prepare(
      `UPDATE users SET password_hash = ?, role = 'admin', is_active = 1 WHERE id = ?`
    ).run(hashPassword(envPasscode), existing.id);
  }
}

export function needsInitialAdminSetup(): boolean {
  const envPasscode = process.env.ADMIN_PASSCODE?.trim();
  if (envPasscode) {
    return false;
  }
  const row = db
    .prepare(`SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND is_active = 1`)
    .get() as { cnt: number };
  return row.cnt === 0;
}

export function createSessionForUser(userId: number): string {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashSessionToken(rawToken);
  const now = Date.now();
  const createdAt = new Date(now).toISOString();
  const expiresAt = new Date(now + SESSION_TTL_MS).toISOString();

  db.prepare(`DELETE FROM sessions WHERE expires_at <= ?`).run(createdAt);
  db.prepare(
    `INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)`
  ).run(tokenHash, userId, expiresAt, createdAt);

  return rawToken;
}

export function authenticateCredentials(username: string, password: string): AuthUser | null {
  const normalizedUsername = username.trim().toLowerCase();
  if (!normalizedUsername || !password) {
    return null;
  }

  const row = db
    .prepare(
      `SELECT id, username, display_name, password_hash, role, is_active, created_at
       FROM users WHERE LOWER(username) = LOWER(?)`
    )
    .get(normalizedUsername) as UserRow | undefined;

  if (!row || row.is_active !== 1) {
    return null;
  }

  if (!verifyPassword(password, row.password_hash)) {
    return null;
  }

  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
    isActive: row.is_active === 1,
  };
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Potrebna je prijava u sustav.' });
    return;
  }

  const rawToken = authHeader.slice('Bearer '.length).trim();
  if (!rawToken) {
    res.status(401).json({ error: 'Nevažeći pristupni token.' });
    return;
  }

  const tokenHash = hashSessionToken(rawToken);
  const nowIso = new Date().toISOString();
  const row = db
    .prepare(
      `SELECT s.token_hash, s.expires_at, u.id, u.username, u.display_name, u.role, u.is_active
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`
    )
    .get(tokenHash) as SessionUserRow | undefined;

  if (!row || row.expires_at <= nowIso || row.is_active !== 1) {
    if (row && row.expires_at <= nowIso) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    }
    res.status(401).json({ error: 'Sesija je istekla. Prijavite se ponovno.' });
    return;
  }

  req.user = {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
    isActive: row.is_active === 1,
  };
  req.sessionTokenHash = tokenHash;
  next();
}

export function requireAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  if (!req.user || req.user.role !== 'admin') {
    res.status(403).json({ error: 'Ova radnja zahtijeva administratorske ovlasti.' });
    return;
  }
  next();
}
