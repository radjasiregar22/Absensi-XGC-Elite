import { scryptSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { db } from './db.js';
import { config } from './config.js';

export function hashPassword(pw) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${scryptSync(pw, salt, 64).toString('hex')}`;
}
export function checkPassword(pw, stored) {
  const [salt, hash] = stored.split(':');
  const got = scryptSync(pw, Buffer.from(salt, 'hex'), 64);
  const want = Buffer.from(hash, 'hex');
  return got.length === want.length && timingSafeEqual(got, want);
}

const COOKIE = 'sid';
const parseCookies = (h = '') =>
  Object.fromEntries(h.split(';').map((c) => c.trim().split('=')).filter((p) => p[0]));

export function startSession(res, userId) {
  const id = randomBytes(32).toString('base64url');
  const ttl = config.sessionTtlHours * 3600;
  db.prepare('INSERT INTO login_sessions VALUES (?,?,?)').run(id, userId, Math.floor(Date.now() / 1000) + ttl);
  res.setHeader('Set-Cookie',
    `${COOKIE}=${id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${ttl}${config.production ? '; Secure' : ''}`);
}
export function endSession(req, res) {
  const id = parseCookies(req.headers.cookie)[COOKIE];
  if (id) db.prepare('DELETE FROM login_sessions WHERE id=?').run(id);
  res.setHeader('Set-Cookie', `${COOKIE}=; HttpOnly; Path=/; Max-Age=0`);
}

/** Middleware: isi req.user dari cookie sesi. */
export function loadUser(req, _res, next) {
  const id = parseCookies(req.headers.cookie)[COOKIE];
  if (id) {
    req.user = db.prepare(
      `SELECT u.id, u.username, u.name, u.role FROM login_sessions s
       JOIN users u ON u.id = s.user_id WHERE s.id=? AND s.expires_at > ?`
    ).get(id, Math.floor(Date.now() / 1000));
  }
  next();
}
export const requireRole = (...roles) => (req, res, next) =>
  !req.user ? res.status(401).json({ error: 'Belum login' })
  : !roles.includes(req.user.role) ? res.status(403).json({ error: 'Tidak diizinkan' })
  : next();
