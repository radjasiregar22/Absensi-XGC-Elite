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
  const r = await signup({ username: 'Siti', name: 'Siti', role: 'member', password: 'rahasia123', group_id: 7 });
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
  assert.equal((await signup({ username: 'BUDI', name: 'X', role: 'member', password: 'rahasia123', group_id: 7 }, '10.0.0.3')).status, 409);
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
  assert.ok(text.startsWith('Nama,Peran,Kelas,Hadir,Total sesi,Persen'));
  assert.ok(text.includes(`"'=HYPERLINK(""x"")"`), text);
  assert.ok(text.includes('budi,member,,2,3,66.7'), text);
});

// ---- Kelompok kelas ----
const G = { AKADEMI: 1, KU8: 2, KU13: 7, KU14: 8, KU1923: 13 };
const adminCall = async (path, body, ip) => call(path, { body, cookie: (await adminLogin(ip)).cookie });

test('kelas: daftar publik berisi 13 kelas berurutan', async () => {
  const r = await call('/api/groups'); // tanpa login (dipakai form sign up)
  assert.equal(r.status, 200);
  assert.equal(r.data.length, 13);
  assert.deepEqual(r.data.map((g) => g.name), ['Kelas Akademi', 'KU8', 'KU9', 'KU10', 'KU11', 'KU12', 'KU13', 'KU14', 'KU15', 'KU16', 'KU17', 'KU18', 'KU19-23']);
});

test('sign up: member wajib memilih kelas yang valid; parent tidak', async () => {
  const base = { name: 'X', password: 'rahasia123' };
  assert.equal((await signup({ ...base, username: 'tanpakelas', role: 'member' }, '40.0.0.1')).status, 400);
  assert.equal((await signup({ ...base, username: 'kelasngawur', role: 'member', group_id: 99 }, '40.0.0.1')).status, 400);
  assert.equal((await signup({ ...base, username: 'kelasteks', role: 'member', group_id: 'KU13' }, '40.0.0.1')).status, 400);
  assert.equal((await signup({ ...base, username: 'daftar1', role: 'member', group_id: G.KU13 }, '40.0.0.2')).status, 201);
  assert.equal((await signup({ ...base, username: 'ortu1', role: 'parent' }, '40.0.0.2')).status, 201);
  const a = await adminLogin('40.0.0.3');
  const users = (await call('/api/users', { cookie: a.cookie })).data;
  const d = users.find((u) => u.username === 'daftar1');
  assert.deepEqual([d.groups, d.group_ids, d.status], ['KU13', [G.KU13], 'pending']);
  assert.equal(users.find((u) => u.username === 'ortu1').groups, null);
  // ditolak -> akun dan keterkaitan kelasnya terhapus (cascade), kelas tidak ikut terhapus
  assert.equal((await call(`/api/users/${d.id}/reject`, { cookie: a.cookie, body: {} })).status, 200);
  assert.equal((await db.prepare('SELECT count(*) c FROM user_groups WHERE user_id=?').bind(d.id).first()).c, 0);
  assert.equal((await call('/api/groups')).data.length, 13);
});

test('admin menetapkan kelas anggota; validasi dan hak akses', async () => {
  await db.prepare("INSERT INTO users (id,username,name,role,password_hash) VALUES (60,'kiki','kiki','member',?),(61,'lala','lala','member',?),(62,'nono','nono','member',?),(63,'pelatih','pelatih','coach',?)")
    .bind(pwHash, pwHash, pwHash, pwHash).run();
  const a = await adminLogin('40.0.1.1');
  const set = (id, group_ids) => call(`/api/users/${id}/groups`, { cookie: a.cookie, body: { group_ids } });
  assert.equal((await set(60, [G.KU13])).status, 200);
  assert.equal((await set(61, [G.KU14])).status, 200);
  assert.equal((await set(63, [G.KU14])).status, 200);
  assert.equal((await set(60, [99])).status, 400);
  assert.equal((await set(60, 'KU13')).status, 400);
  assert.equal((await set(60, [1.5])).status, 400);
  assert.equal((await set(3, [G.KU13])).status, 404);      // parent tidak punya kelas
  assert.equal((await set(9999, [G.KU13])).status, 404);
  const m = await login('budi', '40.0.1.2');
  assert.equal((await call('/api/users/60/groups', { cookie: m.cookie, body: { group_ids: [] } })).status, 403);
  // ganti = menimpa, [] = mengosongkan
  assert.equal((await set(62, [G.KU8, G.KU13])).status, 200);
  assert.equal((await set(62, [G.KU8])).status, 200);
  assert.deepEqual((await call('/api/users', { cookie: a.cookie })).data.find((u) => u.id === 62).group_ids, [G.KU8]);
  assert.equal((await set(62, [])).status, 200);
  assert.deepEqual((await call('/api/users', { cookie: a.cookie })).data.find((u) => u.id === 62).group_ids, []);
  // admin membuat akun dengan kelas
  assert.equal((await call('/api/users', { cookie: a.cookie, body: { username: 'baru8', name: 'B', role: 'member', password: 'rahasia123', group_ids: [G.KU8] } })).status, 201);
  assert.equal((await call('/api/users', { cookie: a.cookie, body: { username: 'ortu8', name: 'O', role: 'parent', password: 'rahasia123', group_ids: [G.KU8] } })).status, 400);
});

test('sesi: kelas divalidasi, tersimpan, dan tampil berurutan', async () => {
  const c = await login('coach', '40.0.2.1');
  const now = Math.floor(Date.now() / 1000);
  const mk = (extra) => call('/api/trainings', { cookie: c.cookie, body: { title: 'T', lat: -6.2, lng: 106.8, radius_m: 200, starts_at: now, ends_at: now + 3600, ...extra } });
  const before = (await db.prepare('SELECT count(*) c FROM trainings').first()).c;
  assert.equal((await mk({ group_ids: [99] })).status, 400);
  assert.equal((await mk({ group_ids: 'x' })).status, 400);
  assert.equal((await db.prepare('SELECT count(*) c FROM trainings').first()).c, before, 'sesi tidak boleh tersisa bila kelas tidak valid');
  const r = await mk({ title: 'Gabungan', group_ids: [G.KU14, G.KU13, G.KU13] });
  assert.equal(r.status, 201);
  const t = (await call('/api/trainings', { cookie: c.cookie })).data.find((x) => x.id === r.data.id);
  assert.equal(t.groups, 'KU13, KU14');
  const none = await mk({ title: 'Semua kelas' });
  assert.equal((await call('/api/trainings', { cookie: c.cookie })).data.find((x) => x.id === none.data.id).groups, null);
});

test('absen: member hanya boleh di sesi kelasnya; coach tidak dibatasi; sesi tanpa kelas terbuka', async () => {
  const c = await login('coach', '40.0.3.1');
  const now = Math.floor(Date.now() / 1000);
  const t = await call('/api/trainings', { cookie: c.cookie, body: { title: 'KU13 saja', lat: -6.2, lng: 106.8, radius_m: 200, starts_at: now, ends_at: now + 3600, group_ids: [G.KU13] } });
  const { makeToken } = await import('../src/qrtoken.js');
  const token = await makeToken(env.QR_SECRET, t.data.id);
  const body = { token, lat: -6.2, lng: 106.8, accuracy: 5 };
  const who = async (u, ip) => (await call('/api/checkin', { cookie: (await login(u, ip)).cookie, body })).status;
  assert.equal(await who('lala', '40.0.3.2'), 403);   // KU14
  assert.equal(await who('nono', '40.0.3.3'), 403);   // belum punya kelas
  const denied = await call('/api/checkin', { cookie: (await login('lala', '40.0.3.4')).cookie, body });
  assert.match(denied.data.error, /KU13/);
  assert.equal(await who('kiki', '40.0.3.5'), 200);   // KU13
  assert.equal(await who('kiki', '40.0.3.6'), 409);   // sudah absen
  assert.equal(await who('coach', '40.0.3.7'), 200);  // coach bebas
  // sesi tanpa kelas: siapa pun boleh
  const open = await call('/api/trainings', { cookie: c.cookie, body: { title: 'Umum', lat: -6.2, lng: 106.8, radius_m: 200, starts_at: now, ends_at: now + 3600 } });
  const tok2 = await makeToken(env.QR_SECRET, open.data.id);
  assert.equal((await call('/api/checkin', { cookie: (await login('nono', '40.0.3.8')).cookie, body: { ...body, token: tok2 } })).status, 200);
});

test('laporan: penyebut mengikuti kelas; kehadiran di sesi kelas lain tidak dihitung', async () => {
  const mkT = async (id, gids) => {
    await mkTraining(id, wib(2026, 3, id - 198, 10));      // 201->3 Mar, 202->4, 203->5, 204->6
    for (const g of gids) await db.prepare('INSERT INTO training_groups VALUES (?,?)').bind(id, g).run();
  };
  await mkT(201, [G.KU13]); await mkT(202, [G.KU14]); await mkT(203, []); await mkT(204, [G.KU13, G.KU14]);
  const at = wib(2026, 3, 3, 11);
  for (const [t, u] of [[201, 60], [203, 60], [202, 61], [203, 61], [204, 61], [201, 61], [203, 62]]) await mkAttend(t, u, at);
  const a = await adminLogin('40.0.4.1');
  const rep = async (q) => (await call(`/api/reports/monthly?month=2026-03${q}`, { cookie: a.cookie })).data.rows;
  const all = await rep('');
  const f = (id) => { const r = all.find((x) => x.id === id); return [r.attended, r.total, r.percent, r.groups]; };
  assert.deepEqual(f(60), [2, 3, 66.7, 'KU13']);       // 201, 203, 204
  assert.deepEqual(f(61), [3, 3, 100, 'KU14']);        // 202, 203, 204; kehadiran di 201 (KU13) tidak dihitung
  assert.deepEqual(f(62), [1, 1, 100, null]);          // tanpa kelas: hanya sesi umum (203)
  assert.deepEqual(f(63), [0, 3, 0, 'KU14']);          // coach KU14: 202, 203, 204
  const k13 = await rep(`&group=${G.KU13}`), k14 = await rep(`&group=${G.KU14}`);
  assert.ok(k13.some((r) => r.id === 60) && k13.every((r) => r.groups.split(', ').includes('KU13')));
  assert.ok(!k13.some((r) => [61, 62, 63].includes(r.id)));
  assert.deepEqual(k14.map((r) => r.id).sort(), [61, 63]);
  assert.deepEqual((await rep('&group=')).length, all.length);
  for (const bad of ['99', 'abc', '1.5']) assert.equal((await call(`/api/reports/monthly?month=2026-03&group=${bad}`, { cookie: a.cookie })).status, 400);
  // ringkasan pribadi memakai aturan yang sama
  const k = await call('/api/summary/me?month=2026-03', { cookie: (await login('kiki', '40.0.4.2')).cookie });
  assert.deepEqual([k.data.attended, k.data.total, k.data.percent], [2, 3, 66.7]);
});

test('laporan CSV memuat kolom Kelas', async () => {
  const a = await adminLogin('40.0.5.1');
  const res = await worker.fetch(new Request('https://x.test/api/reports/monthly?month=2026-03&format=csv',
    { headers: { Cookie: a.cookie, 'CF-Connecting-IP': '40.0.5.1' } }), env);
  const text = new TextDecoder().decode(new Uint8Array(await res.arrayBuffer()));
  assert.ok(text.includes('kiki,member,KU13,2,3,66.7'), text);
  assert.ok(text.includes('pelatih,coach,KU14,0,3,0'), text);
});
