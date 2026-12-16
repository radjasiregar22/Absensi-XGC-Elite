import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/worker.js';
import { hashPassword } from '../src/crypto.js';
import { freshEnv } from './helpers.js';

const { env: base, dispose } = await freshEnv();
after(dispose);
const env = { ...base, ASSETS: { fetch: () => new Response('<html>aset</html>') } };
const db = env.DB;

async function call(path, { body, cookie, ip = '1.1.1.1' } = {}) {
  const res = await worker.fetch(new Request('https://x.test' + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip, ...(cookie && { Cookie: cookie }) },
    body: body && JSON.stringify(body),
  }), env);
  return { status: res.status, data: await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0], res };
}
const pwHash = await hashPassword('password123');
for (const [id, u, role] of [[1, 'admin', 'admin'], [2, 'budi', 'member'], [3, 'ibu', 'parent'], [4, 'ibu2', 'parent'], [5, 'coach', 'coach']])
  await db.prepare('INSERT INTO users (id,username,name,role,password_hash) VALUES (?,?,?,?,?)').bind(id, u, u, role, pwHash).run();
await db.prepare('INSERT INTO parent_links VALUES (3,2)').run();
const login = (username, ip) => call('/api/login', { body: { username, password: 'password123' }, ip });

test('aset statis diteruskan ke ASSETS, bukan ke API', async () => {
  const r = await worker.fetch(new Request('https://x.test/'), env);
  assert.equal(await r.text(), '<html>aset</html>');
});

test('login: cookie HttpOnly+Secure+SameSite', async () => {
  const r = await login('admin', '9.9.9.9');
  assert.equal(r.status, 200);
  const c = r.res.headers.get('set-cookie');
  assert.match(c, /HttpOnly/); assert.match(c, /Secure/); assert.match(c, /SameSite=Strict/);
});

test('login: 5 gagal -> 429, lalu password benar tetap diblokir; user/IP lain tidak', async () => {
  for (let i = 0; i < 5; i++)
    assert.equal((await call('/api/login', { body: { username: 'budi', password: 'salah' }, ip: '2.2.2.2' })).status, 401);
  assert.equal((await login('budi', '2.2.2.2')).status, 429);
  assert.equal((await login('admin', '2.2.2.2')).status, 200);
  assert.equal((await login('budi', '3.3.3.3')).status, 200);
});

test('username tidak dikenal -> 401 sama dengan password salah', async () => {
  const r = await call('/api/login', { body: { username: 'hantu', password: 'x' }, ip: '4.4.4.4' });
  assert.equal(r.status, 401);
});

test('parent hanya melihat anak yang tertaut', async () => {
  const p = await login('ibu', '5.5.5.5');
  assert.equal((await call('/api/children', { cookie: p.cookie })).data.length, 1);
  assert.equal((await call('/api/children/2/attendance', { cookie: p.cookie })).status, 200);
  const q = await login('ibu2', '5.5.5.5');
  assert.equal((await call('/api/children/2/attendance', { cookie: q.cookie })).status, 403);
  assert.equal((await call('/api/children/2/attendance')).status, 401);
});

test('member tidak bisa membuat sesi atau user', async () => {
  const m = await login('budi', '6.6.6.6');
  assert.equal((await call('/api/trainings', { cookie: m.cookie, body: {} })).status, 403);
  assert.equal((await call('/api/users', { cookie: m.cookie, body: {} })).status, 403);
});

test('alur penuh: coach buat sesi + QR, member absen lewat API', async () => {
  const c = await login('coach', '7.7.7.7');
  const now = Math.floor(Date.now() / 1000);
  assert.equal((await call('/api/trainings', { cookie: c.cookie, body: { title: 'T', lat: -6.2, lng: 106.8, radius_m: 500, starts_at: now, ends_at: now + 3600 } })).status, 400);
  const t = await call('/api/trainings', { cookie: c.cookie, body: { title: 'T', lat: -6.2, lng: 106.8, radius_m: 200, starts_at: now, ends_at: now + 3600 } });
  assert.equal(t.status, 201);
  const qr = await call(`/api/trainings/${t.data.id}/qr`, { cookie: c.cookie });
  assert.match(qr.data.svg, /^<svg/);
  const { makeToken } = await import('../src/qrtoken.js');
  const token = await makeToken(env.QR_SECRET, t.data.id);
  const m = await login('budi', '8.8.8.8');
  const far = await call('/api/checkin', { cookie: m.cookie, body: { token, lat: -6.2 + 0.003, lng: 106.8, accuracy: 10 } });
  assert.equal(far.status, 400);
  const ok = await call('/api/checkin', { cookie: m.cookie, body: { token, lat: -6.2 + 0.0005, lng: 106.8, accuracy: 10 } });
  assert.equal(ok.status, 200);
  assert.equal((await call('/api/attendance/me', { cookie: m.cookie })).data.length, 1);
  assert.equal((await call(`/api/trainings/${t.data.id}/attendance`, { cookie: c.cookie })).data.length, 1);
});

// ---- Sign up ----
const signup = (body, ip = '10.0.0.1') => call('/api/signup', { body, ip });
const adminCookie = async () => (await login('admin', '11.11.11.11')).cookie;

test('signup: akun pending tidak bisa login sampai disetujui admin', async () => {
  const r = await signup({ username: 'Siti', name: 'Siti', role: 'member', password: 'rahasia123' });
  assert.equal(r.status, 201);
  const l = await call('/api/login', { body: { username: 'siti', password: 'rahasia123' }, ip: '12.0.0.1' });
  assert.equal(l.status, 403);
  assert.ok(!l.cookie, 'tidak boleh ada cookie sesi');
  // password salah tetap 401 (tidak membocorkan status)
  assert.equal((await call('/api/login', { body: { username: 'siti', password: 'salah' }, ip: '12.0.0.2' })).status, 401);

  const a = await adminCookie();
  const pending = (await call('/api/users', { cookie: a })).data.filter((u) => u.status === 'pending');
  assert.equal(pending.length, 1);
  assert.equal((await call(`/api/users/${pending[0].id}/approve`, { cookie: a, body: {} })).status, 200);
  assert.equal((await call('/api/login', { body: { username: 'siti', password: 'rahasia123' }, ip: '12.0.0.3' })).status, 200);
  // tidak bisa menyetujui dua kali
  assert.equal((await call(`/api/users/${pending[0].id}/approve`, { cookie: a, body: {} })).status, 404);
});

test('signup: role coach/admin dan data tidak valid ditolak', async () => {
  for (const role of ['admin', 'coach', 'xyz', undefined])
    assert.equal((await signup({ username: 'jahat', name: 'J', role, password: 'rahasia123' }, '10.0.0.2')).status, 400);
  assert.equal((await signup({ username: 'ab', name: 'J', role: 'member', password: 'rahasia123' }, '10.0.0.2')).status, 400);
  assert.equal((await signup({ username: 'ok_user', name: 'J', role: 'member', password: 'pendek' }, '10.0.0.2')).status, 400);
  assert.equal((await signup({ username: 'a b', name: 'J', role: 'member', password: 'rahasia123' }, '10.0.0.2')).status, 400);
  assert.equal((await signup({ username: 'ok_user', name: '  ', role: 'member', password: 'rahasia123' }, '10.0.0.2')).status, 400);
});

test('signup: username duplikat (tanpa peduli huruf besar) ditolak', async () => {
  assert.equal((await signup({ username: 'BUDI', name: 'X', role: 'member', password: 'rahasia123' }, '10.0.0.3')).status, 409);
});

test('signup: dibatasi 5 per IP per jam', async () => {
  for (let i = 0; i < 5; i++)
    assert.equal((await signup({ username: `baru${i}`, name: 'B', role: 'parent', password: 'rahasia123' }, '10.0.0.4')).status, 201);
  assert.equal((await signup({ username: 'baru9', name: 'B', role: 'parent', password: 'rahasia123' }, '10.0.0.4')).status, 429);
});

test('persetujuan: hanya admin; tolak menghapus akun pending, bukan akun aktif', async () => {
  const a = await adminCookie();
  const m = await login('budi', '13.0.0.1');
  assert.equal((await call('/api/users', { cookie: m.cookie })).status, 403);
  const pend = (await call('/api/users', { cookie: a })).data.filter((u) => u.status === 'pending');
  assert.ok(pend.length >= 1);
  assert.equal((await call('/api/users/2/approve', { cookie: m.cookie, body: {} })).status, 403);
  assert.equal((await call(`/api/users/${pend[0].id}/reject`, { cookie: a, body: {} })).status, 200);
  assert.equal((await call('/api/users/2/reject', { cookie: a, body: {} })).status, 404); // budi aktif, tidak terhapus
  assert.equal((await login('budi', '13.0.0.2')).status, 200);
});

test('admin menautkan parent baru ke member lewat API', async () => {
  const a = await adminCookie();
  const users = (await call('/api/users', { cookie: a })).data;
  const parent = users.find((u) => u.username === 'ibu2');
  assert.equal((await call('/api/parent-links', { cookie: a, body: { parent_id: parent.id, member_id: 2 } })).status, 201);
});

// ---- Setup admin pertama ----
const setup = (body, ip) => call('/api/setup', { body, ip });
const good = { setup_key: 'kunci-setup-tes', username: 'Pemilik', name: 'Pemilik', password: 'rahasia123' };

test('setup: nonaktif bila SETUP_KEY tidak di-set', async () => {
  assert.equal((await setup(good, '20.0.0.1')).status, 404);
});

test('setup: ditolak selama sudah ada admin, walau kunci benar', async () => {
  env.SETUP_KEY = 'kunci-setup-tes';
  assert.equal((await setup(good, '20.0.0.2')).status, 404);
  delete env.SETUP_KEY;
});

test('setup: kunci salah dibatasi; kunci benar membuat satu admin lalu menutup', async () => {
  await db.prepare("DELETE FROM login_sessions").run();
  await db.prepare("DELETE FROM parent_links").run();
  await db.prepare("DELETE FROM attendance").run();
  await db.prepare("DELETE FROM trainings").run();
  await db.prepare("DELETE FROM users WHERE role='admin'").run(); // simulasi instalasi baru tanpa admin
  env.SETUP_KEY = 'kunci-setup-tes';
  for (let i = 0; i < 5; i++) assert.equal((await setup({ ...good, setup_key: 'salah' }, '20.0.0.3')).status, 403);
  assert.equal((await setup(good, '20.0.0.3')).status, 429);                  // diblokir, walau kunci benar
  assert.equal((await setup({ ...good, password: 'pendek' }, '20.0.0.4')).status, 400);
  assert.equal((await setup(good, '20.0.0.4')).status, 201);
  assert.equal((await setup({ ...good, username: 'lain' }, '20.0.0.5')).status, 404); // sudah ada admin
  const l = await call('/api/login', { body: { username: 'pemilik', password: 'rahasia123' }, ip: '20.0.0.6' });
  assert.equal(l.status, 200);
  assert.equal(l.data.role, 'admin');
  delete env.SETUP_KEY;
});

// ---- Laporan bulanan ----
const adminLogin = (ip) => call('/api/login', { body: { username: 'pemilik', password: 'rahasia123' }, ip }); // admin dari tes setup
const wib = (y, mo, d, h, mi = 0) => Date.UTC(y, mo - 1, d, h, mi) / 1000 - 7 * 3600; // waktu WIB -> epoch detik
const mkTraining = (id, starts) =>
  db.prepare('INSERT INTO trainings (id,title,lat,lng,radius_m,starts_at,ends_at,created_by) VALUES (?,?,?,?,200,?,?,5)')
    .bind(id, `Sesi ${id}`, -6.2, 106.8, starts, starts + 7200).run();
const mkAttend = (tid, uid, at) =>
  db.prepare('INSERT INTO attendance (training_id,user_id,checked_at,lat,lng,accuracy_m,distance_m) VALUES (?,?,?,?,?,5,10)')
    .bind(tid, uid, at, -6.2, 106.8).run();

test('laporan: persen benar, batas bulan WIB, sesi di luar bulan tidak dihitung', async () => {
  await mkTraining(101, wib(2026, 1, 1, 0, 30));   // 1 Jan 00:30 WIB (= 31 Des 17:30 UTC) -> Januari
  await mkTraining(102, wib(2026, 1, 15, 10));
  await mkTraining(103, wib(2026, 1, 20, 10));
  await mkTraining(104, wib(2025, 12, 31, 23, 30)); // Desember
  await mkTraining(105, wib(2026, 2, 1, 0, 30));    // Februari
  for (const t of [101, 102, 104, 105]) await mkAttend(t, 2, wib(2026, 1, 1, 1));
  const c = await login('coach', '30.0.0.1');
  const r = await call('/api/reports/monthly?month=2026-01', { cookie: c.cookie });
  assert.equal(r.status, 200);
  const budi = r.data.rows.find((x) => x.username === undefined && x.id === 2);
  assert.deepEqual([budi.attended, budi.total, budi.percent], [2, 3, 66.7]);
  const coach = r.data.rows.find((x) => x.id === 5);
  assert.deepEqual([coach.attended, coach.total, coach.percent], [0, 3, 0]);
  assert.ok(!r.data.rows.some((x) => x.role === 'admin' || x.role === 'parent'));
});

test('laporan: akun baru dihitung hanya sesi setelah aktif; tanpa sesi -> persen null', async () => {
  await db.prepare("INSERT INTO users (id,username,name,role,password_hash,active_since) VALUES (50,'baru50','Baru','member','x',?)")
    .bind(Math.floor(Date.now() / 1000)).run();
  const c = await login('coach', '30.0.0.2');
  const row = (await call('/api/reports/monthly?month=2026-01', { cookie: c.cookie })).data.rows.find((x) => x.id === 50);
  assert.deepEqual([row.attended, row.total, row.percent], [0, 0, null]);
});

test('laporan: sesi yang belum selesai tidak dihitung; bulan tanpa sesi -> null', async () => {
  const c = await login('coach', '30.0.0.3');
  const cur = (await call('/api/reports/monthly', { cookie: c.cookie })).data;  // bulan berjalan (WIB)
  assert.match(cur.month, /^\d{4}-\d{2}$/);
  assert.equal(cur.rows.find((x) => x.id === 2).total, 0); // sesi "alur penuh" masih berlangsung
  const empty = (await call('/api/reports/monthly?month=2030-05', { cookie: c.cookie })).data.rows.find((x) => x.id === 2);
  assert.equal(empty.percent, null);
});

test('laporan: validasi bulan dan hak akses', async () => {
  const c = await login('coach', '30.0.0.4');
  for (const bad of ['2026-13', '2026-1', 'abc', '2026-01-01'])
    assert.equal((await call(`/api/reports/monthly?month=${bad}`, { cookie: c.cookie })).status, 400);
  const m = await login('budi', '30.0.0.5');
  assert.equal((await call('/api/reports/monthly?month=2026-01', { cookie: m.cookie })).status, 403);
  assert.equal((await call('/api/reports/monthly?month=2026-01')).status, 401);
  const a = await adminLogin('30.0.0.6');
  assert.equal((await call('/api/reports/monthly?month=2026-01', { cookie: a.cookie })).status, 200);
});

test('ringkasan pribadi dan parent', async () => {
  await db.prepare('INSERT OR IGNORE INTO parent_links VALUES (3,2)').run(); // tes setup menghapus tautan lama
  const m = await login('budi', '30.0.0.7');
  const s = await call('/api/summary/me?month=2026-01', { cookie: m.cookie });
  assert.deepEqual([s.data.attended, s.data.total, s.data.percent], [2, 3, 66.7]);
  const p = await login('ibu', '30.0.0.8');
  const k = await call('/api/children/2/summary?month=2026-01', { cookie: p.cookie });
  assert.equal(k.data.percent, 66.7);
  const q = await login('ibu2', '30.0.0.9');
  assert.equal((await call('/api/children/2/summary?month=2026-01', { cookie: q.cookie })).status, 403);
  assert.equal((await call('/api/summary/me', { cookie: p.cookie })).status, 403); // parent bukan member
});

test('CSV: header, BOM, dan injeksi rumus dinetralkan', async () => {
  await db.prepare(`INSERT INTO users (id,username,name,role,password_hash) VALUES (51,'rumus51','=HYPERLINK("x")','member','x')`).run();
  const a = await adminLogin('30.0.0.10');
  const res = await worker.fetch(new Request('https://x.test/api/reports/monthly?month=2026-01&format=csv',
    { headers: { Cookie: a.cookie, 'CF-Connecting-IP': '30.0.0.10' } }), env);
  assert.match(res.headers.get('content-type'), /text\/csv/);
  assert.match(res.headers.get('content-disposition'), /laporan-2026-01\.csv/);
  const bytes = new Uint8Array(await res.arrayBuffer());
  assert.deepEqual([...bytes.slice(0, 3)], [0xef, 0xbb, 0xbf], 'harus berawalan BOM UTF-8 agar Excel membaca benar');
  const text = new TextDecoder().decode(bytes);
  assert.ok(text.startsWith('Nama,Peran,Hadir,Total sesi,Persen'));
  assert.ok(text.includes(`"'=HYPERLINK(""x"")"`), text);
  assert.ok(text.includes('budi,member,2,3,66.7'), text);
});
