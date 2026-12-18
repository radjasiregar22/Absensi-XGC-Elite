import QRCode from 'qrcode';
import { config } from './config.js';
import { checkPassword, hashPassword, DUMMY_HASH, randomId, safeEqual, hmac } from './crypto.js';
import { normalizePhone, sendWhatsApp, waConfigured } from './whatsapp.js';
import { makeToken } from './qrtoken.js';
import { checkIn, HttpError } from './checkin.js';
import { validCoord } from './geo.js';

const ROLES = ['admin', 'coach', 'member'];
const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers } });
const cookieOf = (req, name) =>
  req.headers.get('Cookie')?.split(';').map((c) => c.trim().split('=')).find((p) => p[0] === name)?.[1];
const nowSec = () => Math.floor(Date.now() / 1000);

async function currentUser(env, req) {
  const sid = cookieOf(req, 'sid');
  if (!sid) return null;
  return env.DB.prepare(`SELECT u.id, u.username, u.name, u.role, u.staff, (u.phone IS NOT NULL) AS has_phone, ${HAS_AVATAR} AS has_avatar FROM login_sessions s
    JOIN users u ON u.id = s.user_id WHERE s.id=? AND s.expires_at > ? AND u.status='active' AND u.left_at IS NULL`).bind(sid, nowSec()).first();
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
// Label peran untuk tampilan: staff disimpan sebagai role 'member' + staff=1.
const ROLE_LABEL = `(CASE WHEN u.staff=1 THEN 'staff' ELSE u.role END)`;
const GROUP_NAMES_OF_USER = `(SELECT group_concat(name, ', ') FROM (SELECT g.name FROM user_groups ug JOIN class_groups g ON g.id=ug.group_id WHERE ug.user_id=u.id ORDER BY g.sort))`;
const GROUP_IDS_OF_USER = `(SELECT group_concat(ug.group_id) FROM user_groups ug WHERE ug.user_id=u.id)`;
const idList = (s) => (s ? s.split(',').map(Number) : []);

const COUNTED = `t.starts_at >= ?1 AND t.starts_at < ?2 AND t.ends_at <= ?3 AND t.ends_at > u.active_since
    AND (NOT EXISTS (SELECT 1 FROM training_groups tg WHERE tg.training_id=t.id)
         OR EXISTS (SELECT 1 FROM training_groups tg JOIN user_groups ug ON ug.group_id=tg.group_id
                    WHERE tg.training_id=t.id AND ug.user_id=u.id))`;
// Waktu check-in WIB, "YYYY-MM-DD HH:MM".
const wib = (sec) => new Date((sec + config.tzOffsetHours * 3600) * 1000).toISOString().slice(0, 16).replace('T', ' ');

/** Setiap sesi yang dihitung untuk tiap orang beserta statusnya (filter sama persis dengan monthlyReport):
 *  hadir (+ waktu check-in), izin/sakit (disetujui), atau alpa (termasuk izin/sakit yang masih menunggu atau ditolak). */
async function monthlySessions(db, month, userId = null, groupId = null) {
  const [from, to] = monthRange(month);
  const rows = (await db.prepare(`SELECT u.id AS user_id, t.id AS training_id, t.title, t.starts_at, a.checked_at, a.distance_m,
      (SELECT ab.kind FROM absences ab WHERE ab.training_id=t.id AND ab.user_id=u.id AND ab.status='approved') AS excused
    FROM users u JOIN trainings t ON ${COUNTED}
    LEFT JOIN attendance a ON a.training_id=t.id AND a.user_id=u.id
    WHERE u.status='active' AND u.left_at IS NULL AND u.role IN ('member','coach') AND (?4 IS NULL OR u.id=?4)
      AND (?5 IS NULL OR EXISTS (SELECT 1 FROM user_groups ug WHERE ug.user_id=u.id AND ug.group_id=?5))
    ORDER BY u.id, t.starts_at`).bind(from, to, nowSec(), userId, groupId).all()).results;
  const byUser = new Map();
  for (const r of rows) {
    const status = r.checked_at != null ? 'hadir' : (r.excused ?? 'alpa');
    const list = byUser.get(r.user_id) ?? byUser.set(r.user_id, []).get(r.user_id);
    list.push({ title: r.title, starts_at: r.starts_at, status, checked_at: r.checked_at, distance_m: r.distance_m });
  }
  return byUser;
}

async function monthlyReport(db, month, userId = null, groupId = null) {
  const [from, to] = monthRange(month);
  // Sesi dihitung untuk seseorang bila: bulan ini, sudah selesai, berakhir setelah akun aktif, dan
  // (sesi tidak menarget kelas mana pun ATAU kelasnya beririsan dengan kelas orang tsb).
  const counted = COUNTED;
  const rows = (await db.prepare(`SELECT u.id, u.name, ${ROLE_LABEL} AS role, ${GROUP_NAMES_OF_USER} AS groups,
      (SELECT count(*) FROM trainings t WHERE ${counted}) AS total,
      (SELECT count(*) FROM attendance a JOIN trainings t ON t.id=a.training_id WHERE a.user_id=u.id AND ${counted}) AS attended,
      (SELECT count(*) FROM absences ab JOIN trainings t ON t.id=ab.training_id WHERE ab.user_id=u.id AND ab.status='approved' AND ab.kind='izin' AND ${counted}
         AND NOT EXISTS (SELECT 1 FROM attendance a2 WHERE a2.training_id=t.id AND a2.user_id=u.id)) AS izin,
      (SELECT count(*) FROM absences ab JOIN trainings t ON t.id=ab.training_id WHERE ab.user_id=u.id AND ab.status='approved' AND ab.kind='sakit' AND ${counted}
         AND NOT EXISTS (SELECT 1 FROM attendance a2 WHERE a2.training_id=t.id AND a2.user_id=u.id)) AS sakit
    FROM users u WHERE u.status='active' AND u.left_at IS NULL AND u.role IN ('member','coach') AND (?4 IS NULL OR u.id=?4)
      AND (?5 IS NULL OR EXISTS (SELECT 1 FROM user_groups ug WHERE ug.user_id=u.id AND ug.group_id=?5))
    ORDER BY u.role, u.staff, u.name`).bind(from, to, nowSec(), userId, groupId).all()).results;
  return rows.map((r) => {
    const alpa = r.total - r.attended - r.izin - r.sakit;               // tidak hadir tanpa keterangan
    const required = config.excusedCountsAsAbsent ? r.total : r.total - r.izin - r.sakit; // penyebut persen
    return { ...r, alpa, required, percent: required > 0 ? Math.round((r.attended * 1000) / required) / 10 : null };
  });
}
// Cegah injeksi rumus saat CSV dibuka di spreadsheet.
const csvCell = (v) => {
  let t = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(t)) t = "'" + t;
  return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};

// --- Izin / sakit ---
const KINDS = ['izin', 'sakit'];
const isStaff = (u) => u.role === 'admin' || u.role === 'coach';
const APPLICABLE = `(NOT EXISTS (SELECT 1 FROM training_groups tg WHERE tg.training_id=t.id)
  OR EXISTS (SELECT 1 FROM training_groups tg JOIN user_groups ug ON ug.group_id=tg.group_id WHERE tg.training_id=t.id AND ug.user_id=?))`;

/** Siapa yang diwakili permintaan ini, dan apakah pemanggil berhak atasnya. */
async function absenceTarget(db, user, userIdParam) {
  let id;
  if (user.role === 'member') {
    if (userIdParam != null && Number(userIdParam) !== user.id) throw new HttpError(403, 'Tidak diizinkan');
    id = user.id;
  } else if (isStaff(user)) {
    id = userIdParam == null ? user.id : Number(userIdParam);
    if (!Number.isInteger(id)) throw new HttpError(400, 'user_id tidak valid');
  } else throw new HttpError(403, 'Tidak diizinkan');
  const t = await db.prepare("SELECT id, name, role FROM users WHERE id=? AND status='active' AND left_at IS NULL AND role IN ('member','coach')").bind(id).first();
  if (!t) throw new HttpError(404, 'Member atau coach tidak ditemukan');
  // Coach hanya mengurus member; izin sesama coach hanya oleh admin atau yang bersangkutan.
  if (user.role === 'coach' && t.role === 'coach' && t.id !== user.id) throw new HttpError(403, 'Tidak diizinkan');
  return t;
}
/** Staf boleh memutuskan pengajuan member; coach tidak boleh memutuskan pengajuan dirinya sendiri atau coach lain. */
const canDecide = (user, target) => user.role === 'admin' || (user.role === 'coach' && target.role === 'member');

// --- Bukti izin/sakit ---
/** Jenis file dari byte pertama (bukan dari klaim klien). */
function sniffProof(b) {
  const at = (i, ...v) => v.every((x, k) => b[i + k] === x);
  if (at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (at(0, 0x89, 0x50, 0x4e, 0x47)) return 'image/png';
  if (at(0, 0x25, 0x50, 0x44, 0x46)) return 'application/pdf';
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp';
  return null;
}
/** Foto profil: hanya JPEG/PNG/WebP, jenis ditentukan dari byte pertama. Mengembalikan { mime, bytes } atau melempar 400. */
function parseAvatar(data) {
  if (typeof data !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(data) || data.length > Math.ceil(config.avatarMaxBytes / 3) * 4)
    throw new HttpError(400, `Foto tidak valid atau lebih dari ${Math.round(config.avatarMaxBytes / 1000)} KB`);
  let bytes;
  try { bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0)); } catch { throw new HttpError(400, 'Foto tidak valid'); }
  const mime = bytes.length && bytes.length <= config.avatarMaxBytes ? sniffProof(bytes) : null;
  if (!mime || mime === 'application/pdf') throw new HttpError(400, 'Gunakan foto JPEG, PNG, atau WebP (maks. 150 KB)');
  return { mime, size: bytes.length };
}
const saveAvatar = (db, userId, data, mime, size) => db.prepare(`INSERT INTO avatars (user_id,mime,data,size,updated_at) VALUES (?1,?2,?3,?4,?5)
  ON CONFLICT(user_id) DO UPDATE SET mime=?2, data=?3, size=?4, updated_at=?5`).bind(userId, mime, data, size, nowSec()).run();
const HAS_AVATAR = '(EXISTS (SELECT 1 FROM avatars av WHERE av.user_id=u.id))';
const HAS_PROOF = '(EXISTS (SELECT 1 FROM absence_proofs ap WHERE ap.absence_id=ab.id))';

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
    if (u.left_at) throw new HttpError(403, 'Akun ini sudah tidak aktif. Hubungi admin.');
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

  // --- Lupa password: kode 6 digit dikirim ke WhatsApp nomor yang tersimpan ---
  if (m === 'POST' && p === '/api/password-reset/request') {
    const uname = typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
    const ip = req.headers.get('CF-Connecting-IP') ?? 'unknown';
    const kIp = `resetreq|${ip}`, kUser = `resetreq|u|${uname}`;
    if (await limited(db, kIp, config.resetRequestsPerHour * 2, 3600) || await limited(db, kUser, config.resetRequestsPerHour, 3600))
      throw new HttpError(429, 'Terlalu banyak permintaan. Coba lagi nanti.');
    await hit(db, kIp, 3600); await hit(db, kUser, 3600);
    // Jawaban selalu sama agar tidak membocorkan username mana yang ada atau punya nomor.
    const reply = json({ ok: true, message: 'Jika akun ditemukan dan punya nomor WhatsApp, kode dikirim. Kode berlaku 10 menit. Jika tidak masuk, hubungi admin.' });
    if (!uname || !waConfigured(env)) return reply;
    const u = await db.prepare("SELECT id, phone FROM users WHERE username=? AND status='active' AND left_at IS NULL AND phone IS NOT NULL").bind(uname).first();
    if (!u) return reply;
    const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, '0');
    await db.prepare(`INSERT INTO password_resets (user_id, code_hash, expires_at, attempts) VALUES (?1,?2,?3,0)
      ON CONFLICT(user_id) DO UPDATE SET code_hash=?2, expires_at=?3, attempts=0`)
      .bind(u.id, await hmac(env.QR_SECRET, `reset|${u.id}|${code}`), nowSec() + config.resetCodeTtlSec).run();
    try {
      await sendWhatsApp(env, u.phone, `Kode reset password Absensi XGC Elite: ${code}. Berlaku 10 menit. Jangan bagikan kode ini ke siapa pun. Abaikan pesan ini jika Anda tidak memintanya.`);
    } catch (e) {
      console.error('Gagal kirim WhatsApp:', e.message);
      await db.prepare('DELETE FROM password_resets WHERE user_id=?').bind(u.id).run();
    }
    return reply;
  }
  if (m === 'POST' && p === '/api/password-reset/confirm') {
    const uname = typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
    const { code, password } = body;
    const bad = () => new HttpError(400, 'Kode salah atau sudah kedaluwarsa');
    if (typeof password !== 'string' || password.length < 8 || password.length > 200) throw new HttpError(400, 'Password minimal 8 karakter');
    const key = `resetcf|${req.headers.get('CF-Connecting-IP') ?? 'unknown'}|${uname}`;
    if (await loginBlocked(db, key)) throw new HttpError(429, 'Terlalu banyak percobaan. Coba lagi 15 menit lagi.');
    const row = await db.prepare(`SELECT r.user_id, r.code_hash, r.expires_at, r.attempts FROM password_resets r
      JOIN users u ON u.id=r.user_id WHERE u.username=? AND u.status='active' AND u.left_at IS NULL`).bind(uname).first();
    if (!row || row.expires_at < nowSec() || row.attempts >= config.resetMaxAttempts || typeof code !== 'string' || !/^\d{6}$/.test(code)) {
      await loginFail(db, key); throw bad();
    }
    if (!safeEqual(await hmac(env.QR_SECRET, `reset|${row.user_id}|${code}`), row.code_hash)) {
      await db.prepare('UPDATE password_resets SET attempts=attempts+1 WHERE user_id=?').bind(row.user_id).run();
      await loginFail(db, key); throw bad();
    }
    await db.batch([
      db.prepare('UPDATE users SET password_hash=? WHERE id=?').bind(await hashPassword(password), row.user_id),
      db.prepare('DELETE FROM password_resets WHERE user_id=?').bind(row.user_id),
      db.prepare('DELETE FROM login_sessions WHERE user_id=?').bind(row.user_id), // keluarkan sesi lama di semua perangkat
      db.prepare('DELETE FROM login_attempts WHERE key LIKE ?').bind(`%|${uname}`),
    ]);
    return json({ ok: true });
  }
  if (m === 'POST' && p === '/api/me/password') { // ganti password sendiri (mis. setelah diberi password sementara)
    need(user, ...ROLES);
    const key = `pwchange|${user.id}`;
    if (await loginBlocked(db, key)) throw new HttpError(429, 'Terlalu banyak percobaan. Coba lagi 15 menit lagi.');
    const u = await db.prepare('SELECT password_hash FROM users WHERE id=?').bind(user.id).first();
    if (typeof body.password !== 'string' || !await checkPassword(body.password, u.password_hash)) {
      await loginFail(db, key); throw new HttpError(401, 'Password saat ini salah');
    }
    const np = body.new_password;
    if (typeof np !== 'string' || np.length < 8 || np.length > 200) throw new HttpError(400, 'Password baru minimal 8 karakter');
    const keep = cookieOf(req, 'sid');
    await db.batch([
      db.prepare('UPDATE users SET password_hash=? WHERE id=?').bind(await hashPassword(np), user.id),
      db.prepare('DELETE FROM login_sessions WHERE user_id=? AND id<>?').bind(user.id, keep ?? ''), // perangkat lain keluar
    ]);
    return json({ ok: true });
  }
  if (m === 'POST' && p === '/api/me/phone') {
    need(user, ...ROLES);
    const phone = normalizePhone(body.phone);
    if (!phone) throw new HttpError(400, 'Nomor WhatsApp tidak valid (contoh 081234567890)');
    const key = `phone|${user.id}`;
    if (await loginBlocked(db, key)) throw new HttpError(429, 'Terlalu banyak percobaan. Coba lagi 15 menit lagi.');
    const u = await db.prepare('SELECT password_hash FROM users WHERE id=?').bind(user.id).first();
    if (typeof body.password !== 'string' || !await checkPassword(body.password, u.password_hash)) {
      await loginFail(db, key); throw new HttpError(401, 'Password salah');
    }
    await db.prepare('UPDATE users SET phone=? WHERE id=?').bind(phone, user.id).run();
    return json({ ok: true });
  }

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
    const avatar = body.avatar ? parseAvatar(body.avatar) : null; // foto opsional; divalidasi sebelum akun dibuat
    const phone = normalizePhone(body.phone);
    const uname = typeof username === 'string' ? username.trim().toLowerCase() : '';
    if (!/^[a-z0-9._-]{3,30}$/.test(uname)) throw new HttpError(400, 'Username 3–30 karakter: huruf kecil, angka, titik, strip, garis bawah');
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 60) throw new HttpError(400, 'Nama wajib diisi (maks. 60 karakter)');
    if (!config.selfSignupRoles.includes(role)) throw new HttpError(400, 'Pendaftaran mandiri hanya untuk member atau staff');
    const isStaffSignup = role === 'staff';
    if (typeof password !== 'string' || password.length < 8 || password.length > 200) throw new HttpError(400, 'Password minimal 8 karakter');
    if (!phone) throw new HttpError(400, 'Nomor WhatsApp wajib diisi (contoh 081234567890)');
    const key = `signup|${req.headers.get('CF-Connecting-IP') ?? 'unknown'}`;
    if (await limited(db, key, config.signupMaxPerHour, 3600)) throw new HttpError(429, 'Terlalu banyak pendaftaran dari jaringan ini. Coba lagi nanti.');
    // Member wajib memilih kelas; staff tidak (admin boleh menetapkan kelas nanti).
    const gids = isStaffSignup ? [] : await validGroupIds(db, [group_id]);
    if (!isStaffSignup && !gids.length) throw new HttpError(400, 'Pilih kelas');
    await hit(db, key, 3600);
    let id;
    try {
      id = (await db.prepare("INSERT INTO users (username,name,role,password_hash,status,phone,staff) VALUES (?,?,'member',?,'pending',?,?)")
        .bind(uname, name.trim(), await hashPassword(password), phone, isStaffSignup ? 1 : 0).run()).meta.last_row_id;
    } catch (e) {
      if (String(e.message).includes('UNIQUE')) throw new HttpError(409, 'Username sudah dipakai');
      throw e;
    }
    try {
      if (gids.length) await setUserGroups(db, id, gids);
      if (avatar) await saveAvatar(db, id, body.avatar, avatar.mime, avatar.size);
    } catch (e) { await db.prepare('DELETE FROM users WHERE id=?').bind(id).run(); throw e; }
    return json({ pending: true }, 201);
  }
  if (m === 'GET' && p === '/api/groups') // publik: dipakai form sign up sebelum login
    return json((await db.prepare('SELECT id, name FROM class_groups ORDER BY sort').all()).results);
  if (m === 'GET' && p === '/api/wa-status') { // hanya status siap/belum; tidak pernah mengembalikan token
    need(user, 'admin');
    return json({ ready: waConfigured(env), provider: env.WA_PROVIDER || null, has_token: !!env.WA_TOKEN });
  }
  if (m === 'GET' && p === '/api/users') {
    need(user, 'admin');
    const rows = (await db.prepare(`SELECT u.id, u.username, u.name, ${ROLE_LABEL} AS role, u.status, (u.phone IS NOT NULL) AS has_phone, ${HAS_AVATAR} AS has_avatar, u.left_at, ${GROUP_NAMES_OF_USER} AS groups, ${GROUP_IDS_OF_USER} AS gids
      FROM users u WHERE u.role IN ('member','coach') ORDER BY u.status DESC, u.name LIMIT 500`).all()).results;
    return json(rows.map(({ gids, has_phone, has_avatar, ...r }) => ({ ...r, has_phone: !!has_phone, has_avatar: !!has_avatar, group_ids: idList(gids) })));
  }
  let a;
  // --- Anggota keluar: nonaktifkan (bisa dibatalkan), atau hapus permanen (hanya member yang sudah nonaktif) ---
  if (m === 'POST' && (a = p.match(/^\/api\/users\/(\d+)\/(deactivate|reactivate|delete)$/))) {
    need(user, 'admin');
    const id = Number(a[1]);
    const t = await db.prepare("SELECT id, role, left_at FROM users WHERE id=? AND role IN ('member','coach') AND status='active'").bind(id).first();
    if (!t) throw new HttpError(404, 'Member atau coach tidak ditemukan');
    if (a[2] === 'deactivate') {
      if (t.left_at) throw new HttpError(409, 'Sudah nonaktif');
      await db.batch([
        db.prepare('UPDATE users SET left_at=? WHERE id=?').bind(nowSec(), id),
        db.prepare('DELETE FROM login_sessions WHERE user_id=?').bind(id),
        db.prepare('DELETE FROM password_resets WHERE user_id=?').bind(id),
      ]);
    } else if (a[2] === 'reactivate') {
      if (!t.left_at) throw new HttpError(409, 'Akun masih aktif');
      await db.prepare('UPDATE users SET left_at=NULL WHERE id=?').bind(id).run();
    } else {
      if (!t.left_at) throw new HttpError(409, 'Nonaktifkan dulu sebelum menghapus');
      if (t.role !== 'member') throw new HttpError(400, 'Coach tidak bisa dihapus permanen (ia pencatat sesi); cukup nonaktifkan');
      // Riwayat absensi ikut terhapus. Izin/sakit dan kelas ikut lewat ON DELETE CASCADE.
      await db.batch([
        db.prepare('DELETE FROM attendance WHERE user_id=?').bind(id),
        db.prepare('DELETE FROM parent_links WHERE member_id=? OR parent_id=?').bind(id, id),
        db.prepare('DELETE FROM login_sessions WHERE user_id=?').bind(id),
        db.prepare("DELETE FROM users WHERE id=? AND role='member' AND left_at IS NOT NULL").bind(id),
      ]);
    }
    return json({ ok: true });
  }
  // --- Foto profil: admin mengunggah/menghapus untuk member/coach (termasuk yang masih pending); lihat: diri sendiri, admin, coach ---
  if (m === 'POST' && (a = p.match(/^\/api\/users\/(\d+)\/(avatar|avatar-remove)$/))) {
    need(user, 'admin');
    const id = Number(a[1]);
    if (!await db.prepare("SELECT 1 FROM users WHERE id=? AND role IN ('member','coach')").bind(id).first()) throw new HttpError(404, 'Member atau coach tidak ditemukan');
    if (a[2] === 'avatar-remove') { await db.prepare('DELETE FROM avatars WHERE user_id=?').bind(id).run(); return json({ ok: true }); }
    const { mime, size } = parseAvatar(body.data);
    await saveAvatar(db, id, body.data, mime, size);
    return json({ ok: true, size }, 201);
  }
  if (m === 'GET' && (a = p.match(/^\/api\/users\/(\d+)\/avatar$/))) {
    need(user, 'member', 'coach', 'admin');
    const id = Number(a[1]);
    if (id !== user.id && user.role === 'member') throw new HttpError(403, 'Tidak diizinkan');
    const f = await db.prepare('SELECT mime, data FROM avatars WHERE user_id=?').bind(id).first();
    if (!f) throw new HttpError(404, 'Belum ada foto');
    return new Response(Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0)), { headers: {
      'Content-Type': f.mime, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-cache',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    } });
  }
  // --- Bantuan admin untuk anggota/coach: password sementara dan nomor WhatsApp ---
  if (m === 'POST' && (a = p.match(/^\/api\/users\/(\d+)\/(reset-password|phone)$/))) {
    need(user, 'admin');
    const id = Number(a[1]);
    const target = await db.prepare("SELECT id FROM users WHERE id=? AND role IN ('member','coach') AND status='active' AND left_at IS NULL").bind(id).first();
    if (!target) throw new HttpError(404, 'Member atau coach aktif tidak ditemukan');
    if (a[2] === 'phone') {
      const phone = normalizePhone(body.phone);
      if (!phone) throw new HttpError(400, 'Nomor WhatsApp tidak valid (contoh 081234567890)');
      await db.prepare('UPDATE users SET phone=? WHERE id=?').bind(phone, id).run();
      return json({ ok: true });
    }
    // Password sementara acak, ditampilkan sekali ke admin. Sesi login dan kode reset lama dicabut.
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'; // tanpa huruf/angka yang mirip
    const temp = [...crypto.getRandomValues(new Uint8Array(10))].map((b) => alphabet[b % alphabet.length]).join('');
    await db.batch([
      db.prepare('UPDATE users SET password_hash=? WHERE id=?').bind(await hashPassword(temp), id),
      db.prepare('DELETE FROM login_sessions WHERE user_id=?').bind(id),
      db.prepare('DELETE FROM password_resets WHERE user_id=?').bind(id),
    ]);
    return json({ password: temp });
  }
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
    const { username, name, password } = body;
    const asStaff = body.role === 'staff';                  // staff = role 'member' + penanda staff
    const role = asStaff ? 'member' : body.role;
    const gids = await validGroupIds(db, body.group_ids);
    if (gids.length && !['member', 'coach'].includes(role)) throw new HttpError(400, 'Kelas hanya untuk member, staff, atau coach');
    if (![username, name, password].every((s) => typeof s === 'string' && s.trim()) || !ROLES.includes(role) || password.length < 8)
      throw new HttpError(400, 'Data tidak valid (password min. 8 karakter)');
    const phone = body.phone ? normalizePhone(body.phone) : null;
    if (body.phone && !phone) throw new HttpError(400, 'Nomor WhatsApp tidak valid');
    try {
      const r = await db.prepare('INSERT INTO users (username,name,role,password_hash,active_since,phone,staff) VALUES (?,?,?,?,?,?,?)')
        .bind(username.trim(), name.trim(), role, await hashPassword(password), nowSec(), phone, asStaff ? 1 : 0).run();
      if (gids.length) await setUserGroups(db, r.meta.last_row_id, gids);
      return json({ id: r.meta.last_row_id }, 201);
    } catch (e) {
      if (String(e.message).includes('UNIQUE')) throw new HttpError(409, 'Username sudah dipakai');
      throw e;
    }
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
    return json((await db.prepare(`SELECT u.name, ${ROLE_LABEL} AS role, a.checked_at, a.distance_m FROM attendance a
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
    const sessions = await monthlySessions(db, month, null, groupId);
    if (url.searchParams.get('format') === 'csv') {
      const day = (t) => wib(t.starts_at).slice(0, 10);
      const of = (r, st) => (sessions.get(r.id) ?? []).filter((x) => x.status === st);
      const list = (r, st) => of(r, st).map((x) => `${day(x)} ${x.title}`).join('; ');
      const lines = ['Nama,Peran,Kelas,Hadir,Izin,Sakit,Alpa,Total sesi,Persen,Waktu check-in (WIB),Sesi alpa,Sesi izin,Sesi sakit',
        ...rows.map((r) => [r.name, r.role, r.groups ?? '', r.attended, r.izin, r.sakit, r.alpa, r.total, r.percent ?? '',
          of(r, 'hadir').map((x) => `${wib(x.checked_at)} ${x.title} (${x.distance_m} m)`).join('; '),
          list(r, 'alpa'), list(r, 'izin'), list(r, 'sakit')].map(csvCell).join(','))];
      return new Response('\ufeff' + lines.join('\r\n'), { headers: {
        'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'no-store',
        'Content-Disposition': `attachment; filename="laporan-${month}.csv"` } });
    }
    return json({ month, rows: rows.map((r) => ({ ...r, sessions: sessions.get(r.id) ?? [] })) });
  }
  if (m === 'GET' && p === '/api/summary/me') {
    need(user, 'member', 'coach');
    const month = monthParam(url);
    return json({ month, ...(await monthlyReport(db, month, user.id))[0] });
  }
  // ---- izin / sakit ----
  if (m === 'GET' && p === '/api/members') {
    need(user, 'admin', 'coach');
    const rows = (await db.prepare(`SELECT u.id, u.name, ${ROLE_LABEL} AS role, ${GROUP_NAMES_OF_USER} AS groups FROM users u
      WHERE u.status='active' AND u.left_at IS NULL AND u.role IN ('member','coach') ORDER BY u.role, u.staff, u.name LIMIT 500`).all()).results;
    return json(rows);
  }
  if (m === 'GET' && p === '/api/absence-options') {
    need(user, 'member', 'coach', 'admin');
    const target = await absenceTarget(db, user, url.searchParams.get('user_id'));
    const now = nowSec();
    const rows = (await db.prepare(`SELECT t.id, t.title, t.starts_at, t.ends_at,
        (SELECT group_concat(name, ', ') FROM (SELECT g.name FROM training_groups tg JOIN class_groups g ON g.id=tg.group_id WHERE tg.training_id=t.id ORDER BY g.sort)) AS groups,
        EXISTS (SELECT 1 FROM attendance a WHERE a.training_id=t.id AND a.user_id=?1) AS attended,
        ab.id AS absence_id, ab.kind AS absence_kind, ab.status AS absence_status, ab.note AS absence_note, ${HAS_PROOF} AS has_proof
      FROM trainings t LEFT JOIN absences ab ON ab.training_id=t.id AND ab.user_id=?1
      WHERE ${APPLICABLE.replace('?', '?1')} AND t.ends_at >= ?2 AND t.starts_at <= ?3
      ORDER BY t.starts_at DESC LIMIT 60`)
      .bind(target.id, now - config.absenceDaysAfter * 86400, now + 30 * 86400).all()).results;
    return json({ user: { id: target.id, name: target.name }, sessions: rows });
  }
  if (m === 'GET' && p === '/api/absences/mine') { // status izin/sakit milik pemanggil sendiri
    need(user, 'member', 'coach');
    return json((await db.prepare(`SELECT ab.id, ab.kind, ab.status, ab.note, t.title, t.starts_at, ${HAS_PROOF} AS has_proof
      FROM absences ab JOIN trainings t ON t.id=ab.training_id WHERE ab.user_id=? ORDER BY t.starts_at DESC LIMIT 100`)
      .bind(user.id).all()).results);
  }
  if (m === 'POST' && p === '/api/absences') {
    need(user, 'member', 'coach', 'admin');
    const { training_id, kind, note = '' } = body;
    if (!KINDS.includes(kind)) throw new HttpError(400, 'Jenis harus izin atau sakit');
    if (!Number.isInteger(training_id)) throw new HttpError(400, 'Pilih sesi');
    if (typeof note !== 'string' || note.length > config.absenceNoteMax) throw new HttpError(400, `Catatan maksimal ${config.absenceNoteMax} karakter`);
    const target = await absenceTarget(db, user, body.user_id);
    if (user.role === 'admin' && target.id === user.id) throw new HttpError(400, 'Pilih anggota yang dicatat');
    const t = await db.prepare(`SELECT t.* FROM trainings t WHERE t.id=? AND ${APPLICABLE}`).bind(training_id, target.id).first();
    if (!t) throw new HttpError(400, 'Sesi tidak ditemukan atau bukan untuk kelas anggota ini');
    const now = nowSec();
    if (now > t.ends_at + config.absenceDaysAfter * 86400) throw new HttpError(400, `Batas pengajuan (${config.absenceDaysAfter} hari setelah sesi) sudah lewat`);
    if (await db.prepare('SELECT 1 x FROM attendance WHERE training_id=? AND user_id=?').bind(t.id, target.id).first())
      throw new HttpError(409, 'Sudah tercatat hadir di sesi ini');
    // Staf yang mencatat untuk orang lain langsung disetujui; pengajuan sendiri/orang tua menunggu persetujuan.
    const direct = isStaff(user) && target.id !== user.id;
    const existing = await db.prepare('SELECT status FROM absences WHERE training_id=? AND user_id=?').bind(t.id, target.id).first();
    if (existing?.status === 'approved' && !direct) throw new HttpError(409, 'Sudah disetujui; hubungi coach/admin untuk mengubah');
    const status = direct ? 'approved' : 'pending';
    const saved = await db.prepare(`INSERT INTO absences (training_id,user_id,kind,note,status,created_by,created_at,decided_by,decided_at)
      VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)
      ON CONFLICT(training_id,user_id) DO UPDATE SET kind=?3, note=?4, status=?5, created_by=?6, created_at=?7, decided_by=?8, decided_at=?9
      RETURNING id`)
      .bind(t.id, target.id, kind, note.trim(), status, user.id, now, direct ? user.id : null, direct ? now : null).first();
    return json({ status, id: saved.id }, 201);
  }
  if (m === 'GET' && p === '/api/absences/pending') {
    need(user, 'admin', 'coach');
    const rows = (await db.prepare(`SELECT ab.id, ab.kind, ab.note, ab.created_at, ${HAS_PROOF} AS has_proof, u.name AS user_name, ${ROLE_LABEL} AS user_role,
        ${GROUP_NAMES_OF_USER} AS groups, t.title, t.starts_at
      FROM absences ab JOIN users u ON u.id=ab.user_id JOIN trainings t ON t.id=ab.training_id
      WHERE ab.status='pending' AND (?1 = 'admin' OR (u.role='member')) ORDER BY ab.created_at LIMIT 200`).bind(user.role).all()).results;
    return json(rows);
  }

  // --- bukti izin/sakit: hanya pemohon, anggota yang bersangkutan, admin, dan coach (untuk member) ---
  const proofRoute = p.match(/^\/api\/absences\/(\d+)\/proof$/);
  if (proofRoute && (m === 'GET' || m === 'POST')) {
    need(user, 'member', 'coach', 'admin');
    const row = await db.prepare(`SELECT ab.id, ab.status, ab.created_by, u.id AS uid, u.role AS urole FROM absences ab
      JOIN users u ON u.id=ab.user_id WHERE ab.id=?`).bind(Number(proofRoute[1])).first();
    if (!row) throw new HttpError(404, 'Pengajuan tidak ditemukan');
    const requester = row.uid === user.id || row.created_by === user.id;
    const manager = user.role === 'admin' || (user.role === 'coach' && row.urole === 'member' && row.uid !== user.id);
    if (m === 'GET') {
      if (!requester && !manager) throw new HttpError(403, 'Tidak diizinkan');
      const f = await db.prepare('SELECT mime, data FROM absence_proofs WHERE absence_id=?').bind(row.id).first();
      if (!f) throw new HttpError(404, 'Belum ada bukti');
      const bytes = Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0));
      return new Response(bytes, { headers: {
        'Content-Type': f.mime, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'Content-Disposition': f.mime === 'application/pdf' ? `attachment; filename="bukti-${row.id}.pdf"` : 'inline',
      } });
    }
    // Pemohon boleh mengunggah/mengganti selama belum disetujui; admin/coach berwenang kapan saja.
    if (!manager && !(requester && row.status !== 'approved')) throw new HttpError(403, 'Tidak diizinkan');
    const data = body.data;
    if (typeof data !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(data) || data.length > Math.ceil(config.absenceProofMaxBytes / 3) * 4)
      throw new HttpError(400, `File tidak valid atau lebih dari ${Math.round(config.absenceProofMaxBytes / 1000)} KB`);
    let bytes;
    try { bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0)); } catch { throw new HttpError(400, 'File tidak valid'); }
    if (!bytes.length || bytes.length > config.absenceProofMaxBytes) throw new HttpError(400, `File maksimal ${Math.round(config.absenceProofMaxBytes / 1000)} KB`);
    const mime = sniffProof(bytes);
    if (!mime) throw new HttpError(400, 'Jenis file tidak didukung. Gunakan foto (JPEG/PNG/WebP) atau PDF.');
    await db.prepare(`INSERT INTO absence_proofs (absence_id,mime,data,size,uploaded_by,uploaded_at) VALUES (?1,?2,?3,?4,?5,?6)
      ON CONFLICT(absence_id) DO UPDATE SET mime=?2, data=?3, size=?4, uploaded_by=?5, uploaded_at=?6`)
      .bind(row.id, mime, data, bytes.length, user.id, nowSec()).run();
    return json({ ok: true, size: bytes.length }, 201);
  }
  let ab;
  if (m === 'POST' && (ab = p.match(/^\/api\/absences\/(\d+)\/(decide|cancel)$/))) {
    need(user, 'member', 'coach', 'admin');
    const row = await db.prepare(`SELECT ab.id, ab.status, ab.created_by, u.id AS uid, u.role AS urole FROM absences ab
      JOIN users u ON u.id=ab.user_id WHERE ab.id=?`).bind(Number(ab[1])).first();
    if (!row) throw new HttpError(404, 'Tidak ditemukan');
    const target = { id: row.uid, role: row.urole };
    if (ab[2] === 'decide') {
      if (!isStaff(user) || !canDecide(user, target) || target.id === user.id) throw new HttpError(403, 'Tidak diizinkan');
      const d = body.decision;
      if (!['approve', 'reject'].includes(d)) throw new HttpError(400, 'Keputusan harus approve atau reject');
      await db.prepare('UPDATE absences SET status=?, decided_by=?, decided_at=? WHERE id=?')
        .bind(d === 'approve' ? 'approved' : 'rejected', user.id, nowSec(), row.id).run();
      return json({ ok: true });
    }
    // cancel: pembuat boleh membatalkan selama belum disetujui; staf yang berwenang boleh kapan saja
    const own = row.created_by === user.id && row.status !== 'approved';
    const staff = isStaff(user) && (user.role === 'admin' || target.role === 'member');
    if (!own && !staff) throw new HttpError(403, 'Tidak diizinkan');
    await db.prepare('DELETE FROM absences WHERE id=?').bind(row.id).run();
    return json({ ok: true });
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
