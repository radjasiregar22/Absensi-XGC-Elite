import express from 'express';
import QRCode from 'qrcode';
import { db } from './db.js';
import { config } from './config.js';
import { checkPassword, startSession, endSession, loadUser, requireRole, hashPassword } from './auth.js';
import { makeToken } from './qrtoken.js';
import { checkIn, CheckinError } from './checkin.js';
import { validCoord } from './geo.js';
import { isBlocked, recordFail, recordSuccess } from './ratelimit.js';

const DUMMY_HASH = hashPassword('dummy-untuk-menyamakan-waktu');

export const app = express();
app.disable('x-powered-by');
// Di belakang reverse proxy (Caddy, Fly, Render, dll.) set TRUST_PROXY=1 agar req.ip dan cookie Secure benar.
if (process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY);
app.get('/healthz', (_req, res) => res.type('text').send('ok'));
app.use(express.json({ limit: '10kb' }));
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (config.production) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; media-src 'self' blob:");
  next();
});
app.use(express.static('public'));
app.use(loadUser);

const wrap = (fn) => (req, res, next) => { try { fn(req, res); } catch (e) { next(e); } };

// --- Auth ---
app.post('/api/login', wrap((req, res) => {
  const { username, password } = req.body ?? {};
  if (typeof username !== 'string' || typeof password !== 'string')
    return res.status(400).json({ error: 'Username dan password wajib diisi' });
  const key = `${req.ip}|${username.toLowerCase()}`;
  if (isBlocked(key)) return res.status(429).json({ error: 'Terlalu banyak percobaan. Coba lagi 15 menit lagi.' });
  const u = db.prepare('SELECT * FROM users WHERE username=?').get(username);
  // Bila user tidak ada, tetap hitung hash agar waktu respons tidak membocorkan keberadaan user.
  const ok = checkPassword(password, u ? u.password_hash : DUMMY_HASH) && !!u;
  if (!ok) { recordFail(key); return res.status(401).json({ error: 'Username atau password salah' }); }
  recordSuccess(key);
  startSession(res, u.id);
  res.json({ id: u.id, name: u.name, role: u.role });
}));
app.post('/api/logout', (req, res) => { endSession(req, res); res.json({ ok: true }); });
app.get('/api/me', requireRole('admin', 'coach', 'member', 'parent'), (req, res) => res.json(req.user));

// --- Admin: kelola user ---
app.post('/api/users', requireRole('admin'), wrap((req, res) => {
  const { username, name, role, password } = req.body ?? {};
  if (![username, name, password].every((s) => typeof s === 'string' && s.trim()) ||
      !['admin', 'coach', 'member', 'parent'].includes(role) || password.length < 8)
    return res.status(400).json({ error: 'Data tidak valid (password min. 8 karakter)' });
  try {
    const r = db.prepare('INSERT INTO users (username,name,role,password_hash) VALUES (?,?,?,?)')
      .run(username.trim(), name.trim(), role, hashPassword(password));
    res.status(201).json({ id: Number(r.lastInsertRowid) });
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) return res.status(409).json({ error: 'Username sudah dipakai' });
    throw e;
  }
}));
app.post('/api/parent-links', requireRole('admin'), wrap((req, res) => {
  const { parent_id, member_id } = req.body ?? {};
  const ok = db.prepare(`SELECT (SELECT role FROM users WHERE id=?) p, (SELECT role FROM users WHERE id=?) m`)
    .get(parent_id, member_id);
  if (ok.p !== 'parent' || ok.m !== 'member') return res.status(400).json({ error: 'Pasangan parent/member tidak valid' });
  db.prepare('INSERT OR IGNORE INTO parent_links VALUES (?,?)').run(parent_id, member_id);
  res.status(201).json({ ok: true });
}));

// --- Sesi latihan ---
app.post('/api/trainings', requireRole('admin', 'coach'), wrap((req, res) => {
  const { title, lat, lng, radius_m = config.maxRadiusM, starts_at, ends_at } = req.body ?? {};
  if (typeof title !== 'string' || !title.trim() || !validCoord(lat, lng) ||
      !Number.isInteger(radius_m) || radius_m < 1 || radius_m > config.maxRadiusM ||
      !Number.isInteger(starts_at) || !Number.isInteger(ends_at) || ends_at <= starts_at)
    return res.status(400).json({ error: `Data tidak valid (radius 1–${config.maxRadiusM} m, waktu epoch detik)` });
  const r = db.prepare(`INSERT INTO trainings (title,lat,lng,radius_m,starts_at,ends_at,created_by)
                        VALUES (?,?,?,?,?,?,?)`).run(title.trim(), lat, lng, radius_m, starts_at, ends_at, req.user.id);
  res.status(201).json({ id: Number(r.lastInsertRowid) });
}));
app.get('/api/trainings', requireRole('admin', 'coach', 'member'), (_req, res) =>
  res.json(db.prepare('SELECT * FROM trainings ORDER BY starts_at DESC LIMIT 100').all()));

// QR berganti tiap config.qrWindowSec; klien memanggil ulang secara berkala.
app.get('/api/trainings/:id/qr', requireRole('admin', 'coach'), wrap(async (req, res) => {
  const t = db.prepare('SELECT id FROM trainings WHERE id=?').get(Number(req.params.id));
  if (!t) return res.status(404).json({ error: 'Tidak ditemukan' });
  const svg = await QRCode.toString(makeToken(t.id), { type: 'svg', margin: 1 });
  res.json({ svg, refresh_sec: config.qrWindowSec / 2 });
}));
app.get('/api/trainings/:id/attendance', requireRole('admin', 'coach'), (req, res) =>
  res.json(db.prepare(`SELECT u.name, u.role, a.checked_at, a.distance_m FROM attendance a
    JOIN users u ON u.id=a.user_id WHERE a.training_id=? ORDER BY a.checked_at`).all(Number(req.params.id))));

// --- Absen ---
app.post('/api/checkin', requireRole('member', 'coach'), wrap((req, res) => {
  const { token, lat, lng, accuracy } = req.body ?? {};
  res.json(checkIn({ user: req.user, token, lat, lng, accuracy }));
}));

const HISTORY = `SELECT t.title, t.starts_at, a.checked_at, a.distance_m FROM attendance a
  JOIN trainings t ON t.id=a.training_id WHERE a.user_id=? ORDER BY t.starts_at DESC LIMIT 200`;
app.get('/api/attendance/me', requireRole('member', 'coach'), (req, res) =>
  res.json(db.prepare(HISTORY).all(req.user.id)));
// Parent hanya boleh melihat anak yang tertaut.
app.get('/api/children', requireRole('parent'), (req, res) =>
  res.json(db.prepare(`SELECT u.id, u.name FROM parent_links l JOIN users u ON u.id=l.member_id
                       WHERE l.parent_id=?`).all(req.user.id)));
app.get('/api/children/:id/attendance', requireRole('parent'), (req, res) => {
  const id = Number(req.params.id);
  if (!db.prepare('SELECT 1 FROM parent_links WHERE parent_id=? AND member_id=?').get(req.user.id, id))
    return res.status(403).json({ error: 'Tidak diizinkan' });
  res.json(db.prepare(HISTORY).all(id));
});

app.use((err, _req, res, _next) => {
  if (err instanceof CheckinError) return res.status(err.status).json({ error: err.message });
  console.error(err);
  res.status(500).json({ error: 'Kesalahan server' });
});

if (import.meta.url === `file://${process.argv[1]}`) {
  app.listen(config.port, () => console.log(`http://localhost:${config.port}`));
}
