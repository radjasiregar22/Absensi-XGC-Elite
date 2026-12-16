import QRCode from 'qrcode';
import { config } from './config.js';
import { checkPassword, hashPassword, DUMMY_HASH, randomId, safeEqual } from './crypto.js';
import { makeToken } from './qrtoken.js';
import { checkIn, HttpError } from './checkin.js';
import { validCoord } from './geo.js';

const ROLES = ['admin', 'coach', 'member', 'parent'];
const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers } });
const cookieOf = (req, name) =>
  req.headers.get('Cookie')?.split(';').map((c) => c.trim().split('=')).find((p) => p[0] === name)?.[1];
const nowSec = () => Math.floor(Date.now() / 1000);

async function currentUser(env, req) {
  const sid = cookieOf(req, 'sid');
  if (!sid) return null;
  return env.DB.prepare(`SELECT u.id, u.username, u.name, u.role FROM login_sessions s
    JOIN users u ON u.id = s.user_id WHERE s.id=? AND s.expires_at > ? AND u.status='active'`).bind(sid, nowSec()).first();
}
function need(user, ...roles) {
  if (!user) throw new HttpError(401, 'Belum login');
  if (!roles.includes(user.role)) throw new HttpError(403, 'Tidak diizinkan');
}

// --- Pembatas percobaan (login dan sign up), tersimpan di D1 sehingga berlaku lintas isolate Workers ---
async function limited(db, key, max, windowSec) {
  const e = await db.prepare('SELECT fails, first_at FROM login_attempts WHERE key=?').bind(key).first();
  if (!e) return false;
  if (nowSec() - e.first_at > windowSec) { await db.prepare('DELETE FROM login_attempts WHERE key=?').bind(key).run(); return false; }
  return e.fails >= max;
}
const hit = (db, key, windowSec) => db.prepare(`INSERT INTO login_attempts (key,fails,first_at) VALUES (?1,1,?2)
  ON CONFLICT(key) DO UPDATE SET fails = CASE WHEN ?2 - first_at > ?3 THEN 1 ELSE fails + 1 END,
  first_at = CASE WHEN ?2 - first_at > ?3 THEN ?2 ELSE first_at END`).bind(key, nowSec(), windowSec).run();
const loginBlocked = (db, key) => limited(db, key, config.loginMaxFails, config.loginWindowSec);
const loginFail = (db, key) => hit(db, key, config.loginWindowSec);

// --- Laporan kehadiran bulanan ---
// Aturan hitung (lihat README): persen = sesi yang dihadiri / sesi yang SUDAH SELESAI pada bulan itu
// dan berakhir setelah orang tsb aktif. Semua sesi dihitung untuk semua orang (belum ada kelompok/kelas).
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const wibMonthNow = () => new Date(Date.now() + config.tzOffsetHours * 3600_000).toISOString().slice(0, 7);
function monthRange(month) {
  const [y, m] = month.split('-').map(Number);
  const off = config.tzOffsetHours * 3600;
  return [Date.UTC(y, m - 1, 1) / 1000 - off, Date.UTC(y, m, 1) / 1000 - off];
}
function monthParam(url) {
  const month = url.searchParams.get('month') ?? wibMonthNow();
  if (!MONTH_RE.test(month)) throw new HttpError(400, 'Format bulan harus YYYY-MM');
  return month;
}
// Validasi daftar id kelas terhadap tabel class_groups; mengembalikan id unik.
async function validGroupIds(db, ids) {
  if (ids === undefined || ids === null) return [];
  if (!Array.isArray(ids) || ids.length > 20 || !ids.every(Number.isInteger)) throw new HttpError(400, 'Daftar kelas tidak valid');
  const uniq = [...new Set(ids)];
  if (!uniq.length) return [];
  const found = (await db.prepare(`SELECT id FROM class_groups WHERE id IN (${uniq.map(() => '?').join(',')})`).bind(...uniq).all()).results;
  if (found.length !== uniq.length) throw new HttpError(400, 'Kelas tidak dikenal');
  return uniq;
}
const setUserGroups = (db, userId, ids) => db.batch([
  db.prepare('DELETE FROM user_groups WHERE user_id=?').bind(userId),
  ...ids.map((g) => db.prepare('INSERT INTO user_groups (user_id,group_id) VALUES (?,?)').bind(userId, g)),
]);
const GROUP_NAMES_OF_USER = `(SELECT group_concat(name, ', ') FROM (SELECT g.name FROM user_groups ug JOIN class_groups g ON g.id=ug.group_id WHERE ug.user_id=u.id ORDER BY g.sort))`;
const GROUP_IDS_OF_USER = `(SELECT group_concat(ug.group_id) FROM user_groups ug WHERE ug.user_id=u.id)`;
const idList = (s) => (s ? s.split(',').map(Number) : []);

async function monthlyReport(db, month, userId = null, groupId = null) {
  const [from, to] = monthRange(month);
  // Sesi dihitung untuk seseorang bila: bulan ini, sudah selesai, berakhir setelah akun aktif, dan
  // (sesi tidak menarget kelas mana pun ATAU kelasnya beririsan dengan kelas orang tsb).
  const counted = `t.starts_at >= ?1 AND t.starts_at < ?2 AND t.ends_at <= ?3 AND t.ends_at > u.active_since
    AND (NOT EXISTS (SELECT 1 FROM training_groups tg WHERE tg.training_id=t.id)
         OR EXISTS (SELECT 1 FROM training_groups tg JOIN user_groups ug ON ug.group_id=tg.group_id
                    WHERE tg.training_id=t.id AND ug.user_id=u.id))`;
  const rows = (await db.prepare(`SELECT u.id, u.name, u.role, ${GROUP_NAMES_OF_USER} AS groups,
      (SELECT count(*) FROM trainings t WHERE ${counted}) AS total,
      (SELECT count(*) FROM attendance a JOIN trainings t ON t.id=a.training_id WHERE a.user_id=u.id AND ${counted}) AS attended
    FROM users u WHERE u.status='active' AND u.role IN ('member','coach') AND (?4 IS NULL OR u.id=?4)
      AND (?5 IS NULL OR EXISTS (SELECT 1 FROM user_groups ug WHERE ug.user_id=u.id AND ug.group_id=?5))
    ORDER BY u.role, u.name`).bind(from, to, nowSec(), userId, groupId).all()).results;
  return rows.map((r) => ({ ...r, percent: r.total ? Math.round((r.attended * 1000) / r.total) / 10 : null }));
}
// Cegah injeksi rumus saat CSV dibuka di spreadsheet.
const csvCell = (v) => {
  let t = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(t)) t = "'" + t;
  return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};

const HISTORY = `SELECT t.title, t.starts_at, a.checked_at, a.distance_m FROM attendance a
  JOIN trainings t ON t.id=a.training_id WHERE a.user_id=? ORDER BY t.starts_at DESC LIMIT 200`;

async function route(req, env, url, user) {
  const { pathname: p } = url;
  const m = req.method;
  const body = m === 'POST' ? await req.json().catch(() => ({})) : {};
  const db = env.DB;

  if (m === 'POST' && p === '/api/login') {
    const { username, password } = body;
    if (typeof username !== 'string' || typeof password !== 'string') throw new HttpError(400, 'Username dan password wajib diisi');
    const ip = req.headers.get('CF-Connecting-IP') ?? 'unknown';
    const key = `${ip}|${username.toLowerCase()}`;
    if (await loginBlocked(db, key)) throw new HttpError(429, 'Terlalu banyak percobaan. Coba lagi 15 menit lagi.');
    const u = await db.prepare('SELECT * FROM users WHERE username=?').bind(username).first();
    // Bila user tidak ada, tetap hitung hash agar waktu respons tidak membocorkan keberadaan user.
    const ok = (await checkPassword(password, u ? u.password_hash : DUMMY_HASH)) && !!u;
    if (!ok) { await loginFail(db, key); throw new HttpError(401, 'Username atau password salah'); }
    if (u.status !== 'active') throw new HttpError(403, 'Akun Anda menunggu persetujuan admin');
    await db.prepare('DELETE FROM login_attempts WHERE key=?').bind(key).run();
    const sid = randomId();
    await db.prepare('INSERT INTO login_sessions VALUES (?,?,?)').bind(sid, u.id, nowSec() + config.sessionTtlSec).run();
    // Workers selalu lewat HTTPS, jadi cookie boleh Secure. (Localhost dikecualikan browser.)
    return json({ id: u.id, name: u.name, role: u.role }, 200,
      { 'Set-Cookie': `sid=${sid}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${config.sessionTtlSec}` });
  }
  if (m === 'POST' && p === '/api/logout') {
    const sid = cookieOf(req, 'sid');
    if (sid) await db.prepare('DELETE FROM login_sessions WHERE id=?').bind(sid).run();
    return json({ ok: true }, 200, { 'Set-Cookie': 'sid=; HttpOnly; Secure; Path=/; Max-Age=0' });
  }
  if (m === 'GET' && p === '/api/me') { need(user, ...ROLES); return json(user); }

  // Pembuatan admin pertama tanpa komputer: butuh secret SETUP_KEY dari dasbor Cloudflare.
  // Hanya berfungsi selama BELUM ada admin; setelah itu selalu ditolak (404).
  if (m === 'POST' && p === '/api/setup') {
    const { setup_key, username, name, password } = body;
    if (!env.SETUP_KEY) throw new HttpError(404, 'Tidak ditemukan');
    const key = `setup|${req.headers.get('CF-Connecting-IP') ?? 'unknown'}`;
    if (await limited(db, key, config.loginMaxFails, config.loginWindowSec)) throw new HttpError(429, 'Terlalu banyak percobaan. Coba lagi 15 menit lagi.');
    if (await db.prepare("SELECT 1 x FROM users WHERE role='admin' LIMIT 1").first()) throw new HttpError(404, 'Tidak ditemukan');
    if (typeof setup_key !== 'string' || !safeEqual(setup_key, env.SETUP_KEY)) {
      await hit(db, key, config.loginWindowSec);
      throw new HttpError(403, 'Kunci setup salah');
    }
    const uname = typeof username === 'string' ? username.trim().toLowerCase() : '';
    if (!/^[a-z0-9._-]{3,30}$/.test(uname)) throw new HttpError(400, 'Username 3–30 karakter: huruf kecil, angka, titik, strip, garis bawah');
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 60) throw new HttpError(400, 'Nama wajib diisi (maks. 60 karakter)');
    if (typeof password !== 'string' || password.length < 8 || password.length > 200) throw new HttpError(400, 'Password minimal 8 karakter');
    // Atomik: sisipkan hanya jika masih belum ada admin (mencegah dua permintaan serentak membuat dua admin).
    const r = await db.prepare(`INSERT INTO users (username,name,role,password_hash,active_since)
      SELECT ?,?,'admin',?,? WHERE NOT EXISTS (SELECT 1 FROM users WHERE role='admin')`)
      .bind(uname, name.trim(), await hashPassword(password), nowSec()).run().catch((e) => {
        if (String(e.message).includes('UNIQUE')) throw new HttpError(409, 'Username sudah dipakai');
        throw e;
      });
    if (!r.meta.changes) throw new HttpError(404, 'Tidak ditemukan');
    return json({ ok: true }, 201);
  }
  if (m === 'POST' && p === '/api/signup') {
    const { username, name, role, password, group_id } = body;
    const uname = typeof username === 'string' ? username.trim().toLowerCase() : '';
    if (!/^[a-z0-9._-]{3,30}$/.test(uname)) throw new HttpError(400, 'Username 3–30 karakter: huruf kecil, angka, titik, strip, garis bawah');
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 60) throw new HttpError(400, 'Nama wajib diisi (maks. 60 karakter)');
    if (!config.selfSignupRoles.includes(role)) throw new HttpError(400, 'Pendaftaran mandiri hanya untuk member atau parent');
    if (typeof password !== 'string' || password.length < 8 || password.length > 200) throw new HttpError(400, 'Password minimal 8 karakter');
    const key = `signup|${req.headers.get('CF-Connecting-IP') ?? 'unknown'}`;
    if (await limited(db, key, config.signupMaxPerHour, 3600)) throw new HttpError(429, 'Terlalu banyak pendaftaran dari jaringan ini. Coba lagi nanti.');
    // Member wajib memilih kelas; parent tidak (kelas anak ditentukan admin).
    const gids = role === 'member' ? await validGroupIds(db, [group_id]) : [];
    if (role === 'member' && !gids.length) throw new HttpError(400, 'Pilih kelas');
    await hit(db, key, 3600);
    let id;
    try {
      id = (await db.prepare("INSERT INTO users (username,name,role,password_hash,status) VALUES (?,?,?,?,'pending')")
        .bind(uname, name.trim(), role, await hashPassword(password)).run()).meta.last_row_id;
    } catch (e) {
      if (String(e.message).includes('UNIQUE')) throw new HttpError(409, 'Username sudah dipakai');
      throw e;
    }
    if (gids.length) {
      try { await setUserGroups(db, id, gids); }
      catch (e) { await db.prepare('DELETE FROM users WHERE id=?').bind(id).run(); throw e; }
    }
    return json({ pending: true }, 201);
  }
  if (m === 'GET' && p === '/api/groups') // publik: dipakai form sign up sebelum login
    return json((await db.prepare('SELECT id, name FROM class_groups ORDER BY sort').all()).results);
  if (m === 'GET' && p === '/api/users') {
    need(user, 'admin');
    const rows = (await db.prepare(`SELECT u.id, u.username, u.name, u.role, u.status, ${GROUP_NAMES_OF_USER} AS groups, ${GROUP_IDS_OF_USER} AS gids
      FROM users u WHERE u.role IN ('member','parent','coach') ORDER BY u.status DESC, u.name LIMIT 500`).all()).results;
    return json(rows.map(({ gids, ...r }) => ({ ...r, group_ids: idList(gids) })));
  }
  let a;
  if (m === 'POST' && (a = p.match(/^\/api\/users\/(\d+)\/groups$/))) {
    need(user, 'admin');
    const id = Number(a[1]);
    const target = await db.prepare('SELECT role FROM users WHERE id=?').bind(id).first();
    if (!target || !['member', 'coach'].includes(target.role)) throw new HttpError(404, 'Member atau coach tidak ditemukan');
    await setUserGroups(db, id, await validGroupIds(db, body.group_ids));
    return json({ ok: true });
  }
  if (m === 'POST' && (a = p.match(/^\/api\/users\/(\d+)\/(approve|reject)$/))) {
    need(user, 'admin');
    const id = Number(a[1]);
    // Hanya akun pending yang bisa disetujui/ditolak; tolak = hapus.
    const r = a[2] === 'approve'
      ? await db.prepare("UPDATE users SET status='active', active_since=? WHERE id=? AND status='pending'").bind(nowSec(), id).run()
      : await db.prepare("DELETE FROM users WHERE id=? AND status='pending'").bind(id).run();
    if (!r.meta.changes) throw new HttpError(404, 'Akun pending tidak ditemukan');
    return json({ ok: true });
  }

  if (m === 'POST' && p === '/api/users') {
    need(user, 'admin');
    const { username, name, role, password } = body;
    const gids = await validGroupIds(db, body.group_ids);
    if (gids.length && !['member', 'coach'].includes(role)) throw new HttpError(400, 'Kelas hanya untuk member atau coach');
    if (![username, name, password].every((s) => typeof s === 'string' && s.trim()) || !ROLES.includes(role) || password.length < 8)
      throw new HttpError(400, 'Data tidak valid (password min. 8 karakter)');
    try {
      const r = await db.prepare('INSERT INTO users (username,name,role,password_hash,active_since) VALUES (?,?,?,?,?)')
        .bind(username.trim(), name.trim(), role, await hashPassword(password), nowSec()).run();
      if (gids.length) await setUserGroups(db, r.meta.last_row_id, gids);
      return json({ id: r.meta.last_row_id }, 201);
    } catch (e) {
      if (String(e.message).includes('UNIQUE')) throw new HttpError(409, 'Username sudah dipakai');
      throw e;
    }
  }
  if (m === 'POST' && p === '/api/parent-links') {
    need(user, 'admin');
    const { parent_id, member_id } = body;
    const r = await db.prepare('SELECT (SELECT role FROM users WHERE id=?) p, (SELECT role FROM users WHERE id=?) m')
      .bind(parent_id ?? null, member_id ?? null).first();
    if (r.p !== 'parent' || r.m !== 'member') throw new HttpError(400, 'Pasangan parent/member tidak valid');
    await db.prepare('INSERT OR IGNORE INTO parent_links VALUES (?,?)').bind(parent_id, member_id).run();
    return json({ ok: true }, 201);
  }

  if (m === 'POST' && p === '/api/trainings') {
    need(user, 'admin', 'coach');
    const { title, lat, lng, radius_m = config.maxRadiusM, starts_at, ends_at } = body;
    const gids = await validGroupIds(db, body.group_ids);
    if (typeof title !== 'string' || !title.trim() || !validCoord(lat, lng) ||
        !Number.isInteger(radius_m) || radius_m < 1 || radius_m > config.maxRadiusM ||
        !Number.isInteger(starts_at) || !Number.isInteger(ends_at) || ends_at <= starts_at)
      throw new HttpError(400, `Data tidak valid (radius 1–${config.maxRadiusM} m, waktu epoch detik)`);
    const r = await db.prepare(`INSERT INTO trainings (title,lat,lng,radius_m,starts_at,ends_at,created_by)
      VALUES (?,?,?,?,?,?,?)`).bind(title.trim(), lat, lng, radius_m, starts_at, ends_at, user.id).run();
    const id = r.meta.last_row_id;
    if (gids.length) {
      try {
        await db.batch(gids.map((g) => db.prepare('INSERT INTO training_groups (training_id,group_id) VALUES (?,?)').bind(id, g)));
      } catch (e) { await db.prepare('DELETE FROM trainings WHERE id=?').bind(id).run(); throw e; }
    }
    return json({ id }, 201);
  }
  if (m === 'GET' && p === '/api/trainings') {
    need(user, 'admin', 'coach', 'member');
    const rows = (await db.prepare(`SELECT t.*,
        (SELECT group_concat(name, ', ') FROM (SELECT g.name FROM training_groups tg JOIN class_groups g ON g.id=tg.group_id WHERE tg.training_id=t.id ORDER BY g.sort)) AS groups
      FROM trainings t ORDER BY t.starts_at DESC LIMIT 100`).all()).results;
    return json(rows);
  }
  let g;
  if (m === 'GET' && (g = p.match(/^\/api\/trainings\/(\d+)\/qr$/))) {
    need(user, 'admin', 'coach');
    const t = await db.prepare('SELECT id FROM trainings WHERE id=?').bind(Number(g[1])).first();
    if (!t) throw new HttpError(404, 'Tidak ditemukan');
    const svg = await QRCode.toString(await makeToken(env.QR_SECRET, t.id), { type: 'svg', margin: 1 });
    return json({ svg, refresh_sec: config.qrWindowSec / 2 });
  }
  if (m === 'GET' && (g = p.match(/^\/api\/trainings\/(\d+)\/attendance$/))) {
    need(user, 'admin', 'coach');
    return json((await db.prepare(`SELECT u.name, u.role, a.checked_at, a.distance_m FROM attendance a
      JOIN users u ON u.id=a.user_id WHERE a.training_id=? ORDER BY a.checked_at`).bind(Number(g[1])).all()).results);
  }

  if (m === 'POST' && p === '/api/checkin') {
    need(user, 'member', 'coach');
    const { token, lat, lng, accuracy } = body;
    return json(await checkIn({ db, secret: env.QR_SECRET, user, token, lat, lng, accuracy }));
  }
  if (m === 'GET' && p === '/api/attendance/me') {
    need(user, 'member', 'coach');
    return json((await db.prepare(HISTORY).bind(user.id).all()).results);
  }
  if (m === 'GET' && p === '/api/reports/monthly') {
    need(user, 'admin', 'coach');
    const month = monthParam(url);
    const gq = url.searchParams.get('group');
    let groupId = null;
    if (gq !== null && gq !== '') {
      groupId = Number(gq);
      if (!Number.isInteger(groupId) || !(await db.prepare('SELECT 1 x FROM class_groups WHERE id=?').bind(groupId).first()))
        throw new HttpError(400, 'Kelas tidak dikenal');
    }
    const rows = await monthlyReport(db, month, null, groupId);
    if (url.searchParams.get('format') === 'csv') {
      const csv = ['Nama,Peran,Kelas,Hadir,Total sesi,Persen',
        ...rows.map((r) => [r.name, r.role, r.groups ?? '', r.attended, r.total, r.percent ?? ''].map(csvCell).join(','))].join('\r\n');
      return new Response('\ufeff' + csv, { headers: {
        'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'no-store',
        'Content-Disposition': `attachment; filename="laporan-${month}.csv"` } });
    }
    return json({ month, rows });
  }
  if (m === 'GET' && p === '/api/summary/me') {
    need(user, 'member', 'coach');
    const month = monthParam(url);
    return json({ month, ...(await monthlyReport(db, month, user.id))[0] });
  }
  if (m === 'GET' && p === '/api/children') {
    need(user, 'parent');
    return json((await db.prepare(`SELECT u.id, u.name FROM parent_links l JOIN users u ON u.id=l.member_id
      WHERE l.parent_id=?`).bind(user.id).all()).results);
  }
  if (m === 'GET' && (g = p.match(/^\/api\/children\/(\d+)\/summary$/))) {
    need(user, 'parent');
    const id = Number(g[1]);
    if (!await db.prepare('SELECT 1 x FROM parent_links WHERE parent_id=? AND member_id=?').bind(user.id, id).first())
      throw new HttpError(403, 'Tidak diizinkan');
    const month = monthParam(url);
    return json({ month, ...(await monthlyReport(db, month, id))[0] });
  }
  if (m === 'GET' && (g = p.match(/^\/api\/children\/(\d+)\/attendance$/))) {
    need(user, 'parent');
    const id = Number(g[1]);
    if (!await db.prepare('SELECT 1 x FROM parent_links WHERE parent_id=? AND member_id=?').bind(user.id, id).first())
      throw new HttpError(403, 'Tidak diizinkan');
    return json((await db.prepare(HISTORY).bind(id).all()).results);
  }
  throw new HttpError(404, 'Tidak ditemukan');
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req); // berkas statis di /public
    try {
      if (!env.QR_SECRET) throw new Error('QR_SECRET belum di-set');
      return await route(req, env, url, await currentUser(env, req));
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: 'Kesalahan server' }, 500);
    }
  },
};
