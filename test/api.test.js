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
const signup = (body, ip = '10.0.0.1') => call('/api/signup', { body: { phone: '081234567890', ...body }, ip });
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
    assert.equal((await signup({ username: `baru${i}`, name: 'B', role: 'member', password: 'rahasia123', group_id: 7 }, '10.0.0.4')).status, 201);
  assert.equal((await signup({ username: 'baru9', name: 'B', role: 'member', password: 'rahasia123', group_id: 7 }, '10.0.0.4')).status, 429);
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

test('ringkasan pribadi; akun parent lama tidak punya akses', async () => {
  const m = await login('budi', '30.0.0.7');
  const s = await call('/api/summary/me?month=2026-01', { cookie: m.cookie });
  assert.deepEqual([s.data.attended, s.data.total, s.data.percent], [2, 3, 66.7]);
  const p = await login('ibu', '30.0.0.8');
  assert.equal((await call('/api/summary/me', { cookie: p.cookie })).status, 403); // peran parent sudah dihapus
  assert.equal((await call('/api/children', { cookie: p.cookie })).status, 404);
  assert.equal((await call('/api/me', { cookie: p.cookie })).status, 403);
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
  assert.ok(text.startsWith('Nama,Peran,Kelas,Hadir,Izin,Sakit,Alpa,Total sesi,Persen'));
  assert.ok(text.includes(`"'=HYPERLINK(""x"")"`), text);
  assert.ok(text.includes('budi,member,,2,0,0,1,3,66.7'), text);
});

test('laporan: semua detail sesi (hadir/izin/sakit/alpa dengan tanggal dan jam WIB) ada di JSON dan satu CSV', async () => {
  const a = await adminLogin('30.0.0.11');
  const rows = (await call('/api/reports/monthly?month=2026-01', { cookie: a.cookie })).data.rows;
  const budi = rows.find((x) => x.id === 2);
  const hadir = budi.sessions.filter((x) => x.status === 'hadir');
  assert.equal(hadir.length, budi.attended);                                            // sama dengan angka "Hadir"
  assert.deepEqual(hadir.map((x) => x.checked_at), [wib(2026, 1, 1, 1), wib(2026, 1, 1, 1)]);
  assert.equal(budi.sessions.filter((x) => x.status === 'alpa').length, budi.alpa);
  assert.equal(budi.sessions.length, budi.total);
  const get = async (q = '') => { const r = await worker.fetch(new Request(`https://x.test/api/reports/monthly?month=2026-01&format=csv${q}`,
    { headers: { Cookie: a.cookie, 'CF-Connecting-IP': '30.0.0.11' } }), env); return [r, await r.text()]; };
  const [r1, csv] = await get();
  assert.match(r1.headers.get('content-disposition'), /laporan-2026-01\.csv/);
  assert.ok(csv.split('\r\n')[0].endsWith(',Persen,Waktu check-in (WIB),Sesi alpa,Sesi izin,Sesi sakit'));
  const line = csv.split('\r\n').find((l) => l.startsWith('budi,member'));
  assert.ok(line.includes(',2,0,0,1,3,66.7,2026-01-01 01:00 Sesi 101 (10 m); 2026-01-01 01:00 Sesi 102 (10 m),2026-01-20 Sesi 103,,'), line);
  assert.ok(!csv.includes('detail'));
  const m = await login('budi', '30.0.0.12');
  assert.equal((await call('/api/reports/monthly?month=2026-01&format=csv', { cookie: m.cookie })).status, 403);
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

test('sign up: member wajib memilih kelas yang valid; peran parent ditolak', async () => {
  const base = { name: 'X', password: 'rahasia123' };
  assert.equal((await signup({ ...base, username: 'tanpakelas', role: 'member' }, '40.0.0.1')).status, 400);
  assert.equal((await signup({ ...base, username: 'kelasngawur', role: 'member', group_id: 99 }, '40.0.0.1')).status, 400);
  assert.equal((await signup({ ...base, username: 'kelasteks', role: 'member', group_id: 'KU13' }, '40.0.0.1')).status, 400);
  assert.equal((await signup({ ...base, username: 'daftar1', role: 'member', group_id: G.KU13 }, '40.0.0.2')).status, 201);
  assert.equal((await signup({ ...base, username: 'ortu1', role: 'parent', group_id: G.KU13 }, '40.0.0.2')).status, 400);
  const a = await adminLogin('40.0.0.3');
  const users = (await call('/api/users', { cookie: a.cookie })).data;
  const d = users.find((u) => u.username === 'daftar1');
  assert.deepEqual([d.groups, d.group_ids, d.status], ['KU13', [G.KU13], 'pending']);
  assert.ok(!users.some((u) => u.username === 'ortu1'));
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
  assert.ok(text.includes('kiki,member,KU13,2,0,0,1,3,66.7'), text);
  assert.ok(text.includes('pelatih,coach,KU14,0,0,0,3,3,0'), text);
});

// ---- Izin / sakit ----
const { config } = await import('../src/config.js');
const DAY = 86400;
const nowS = () => Math.floor(Date.now() / 1000);
const coachCall = async (path, body, ip) => call(path, { body, cookie: (await login('coach', ip)).cookie });
const mkTrainingAt = (id, starts, gids = []) =>
  mkTraining(id, starts).then(() => Promise.all(gids.map((g) => db.prepare('INSERT INTO training_groups VALUES (?,?)').bind(id, g).run())));
const mkAbs = (tid, uid, kind, status) =>
  db.prepare("INSERT INTO absences (training_id,user_id,kind,status,created_by,created_at) VALUES (?,?,?,?,5,0)").bind(tid, uid, kind, status).run();

test('izin/sakit: laporan menghitung hadir, izin, sakit, alpa; penyebut mengecualikan yang disetujui', async () => {
  for (const id of [301, 302, 303, 304]) await mkTrainingAt(id, wib(2026, 4, id - 300, 10));
  await mkTrainingAt(305, wib(2026, 4, 5, 10), [G.KU13]);
  await mkTrainingAt(306, wib(2026, 4, 6, 10), [G.KU14]);
  const at = wib(2026, 4, 1, 11);
  for (const t of [301, 302]) await mkAttend(t, 60, at);                 // kiki (KU13) hadir 301, 302
  await mkAbs(301, 60, 'izin', 'approved');                              // izin tapi hadir -> hadir menang
  await mkAbs(303, 60, 'izin', 'approved');
  await mkAbs(304, 60, 'sakit', 'approved');
  await mkAbs(305, 60, 'sakit', 'pending');                              // pending = alpa
  for (const t of [301, 302, 303, 304]) await mkAbs(t, 61, 'izin', 'approved'); // lala (KU14)
  await mkAbs(306, 61, 'sakit', 'rejected');                             // ditolak = alpa
  for (const t of [301, 302, 303, 304]) await mkAbs(t, 62, 'sakit', 'approved'); // nono (tanpa kelas)
  const a = await adminLogin('50.0.0.1');
  const row = async (id) => (await call('/api/reports/monthly?month=2026-04', { cookie: a.cookie })).data.rows.find((x) => x.id === id);
  const f = (r) => [r.attended, r.izin, r.sakit, r.alpa, r.total, r.required, r.percent];
  assert.deepEqual(f(await row(60)), [2, 1, 1, 1, 5, 3, 66.7]);
  assert.deepEqual(f(await row(61)), [0, 4, 0, 1, 5, 1, 0]);
  assert.deepEqual(f(await row(62)), [0, 0, 4, 0, 4, 0, null]);          // semua dimaafkan -> tidak ada penyebut
  config.excusedCountsAsAbsent = true;                                    // kebijakan alternatif
  try {
    assert.deepEqual(f(await row(60)), [2, 1, 1, 1, 5, 5, 40]);
    assert.deepEqual(f(await row(62)), [0, 0, 4, 0, 4, 4, 0]);
  } finally { config.excusedCountsAsAbsent = false; }
  const s = await call('/api/summary/me?month=2026-04', { cookie: (await login('kiki', '50.0.0.2')).cookie });
  assert.deepEqual([s.data.attended, s.data.izin, s.data.sakit, s.data.alpa, s.data.percent], [2, 1, 1, 1, 66.7]);
});

test('izin/sakit: alur member -> pending -> staf menyetujui', async () => {
  const sid = 401; await mkTrainingAt(sid, nowS() + DAY);
  const m = await login('budi', '50.1.0.1');
  const post = (body, cookie = m.cookie) => call('/api/absences', { cookie, body });
  assert.equal((await post({ training_id: sid, kind: 'cuti' })).status, 400);
  assert.equal((await post({ training_id: 'x', kind: 'izin' })).status, 400);
  assert.equal((await post({ training_id: sid, kind: 'izin', note: 'x'.repeat(201) })).status, 400);
  assert.equal((await post({ training_id: sid, kind: 'izin', user_id: 60 })).status, 403);   // bukan dirinya
  assert.equal((await post({ training_id: 99999, kind: 'izin' })).status, 400);
  const r1 = await post({ training_id: sid, kind: 'izin', note: 'acara keluarga' });
  assert.deepEqual([r1.status, r1.data.status], [201, 'pending']);
  assert.equal((await post({ training_id: sid, kind: 'sakit', note: 'demam' })).status, 201); // ubah selagi pending
  const opts = (await call('/api/absence-options', { cookie: m.cookie })).data.sessions.find((x) => x.id === sid);
  assert.deepEqual([opts.absence_kind, opts.absence_status, opts.attended], ['sakit', 'pending', 0]);
  // staf melihat dan memutuskan
  const c = await login('coach', '50.1.0.2');
  const pend = (await call('/api/absences/pending', { cookie: c.cookie })).data;
  const item = pend.find((x) => x.user_name === 'budi' && x.kind === 'sakit');
  assert.ok(item && item.note === 'demam');
  assert.equal((await call(`/api/absences/${item.id}/decide`, { cookie: m.cookie, body: { decision: 'approve' } })).status, 403); // member tak boleh
  assert.equal((await call(`/api/absences/${item.id}/decide`, { cookie: c.cookie, body: { decision: 'mungkin' } })).status, 400);
  assert.equal((await call(`/api/absences/${item.id}/decide`, { cookie: c.cookie, body: { decision: 'approve' } })).status, 200);
  assert.equal((await post({ training_id: sid, kind: 'izin' })).status, 409);                    // sudah disetujui
  assert.equal((await call(`/api/absences/${item.id}/cancel`, { cookie: m.cookie, body: {} })).status, 403); // tak bisa batal setelah disetujui
  assert.ok(!(await call('/api/absences/pending', { cookie: c.cookie })).data.some((x) => x.id === item.id));
  assert.equal((await call(`/api/absences/${item.id}/cancel`, { cookie: c.cookie, body: {} })).status, 200); // staf boleh
  assert.equal((await post({ training_id: sid, kind: 'izin' })).status, 201);                    // bisa ajukan lagi
  const mine = (await call('/api/absences/pending', { cookie: c.cookie })).data.find((x) => x.user_name === 'budi');
  assert.equal((await call(`/api/absences/${mine.id}/cancel`, { cookie: m.cookie, body: {} })).status, 200); // pemilik batal saat pending
});

test('izin/sakit: member dan coach melihat status pengajuannya sendiri', async () => {
  const sid = 490; await mkTrainingAt(sid, nowS() + DAY);
  const m = await login('budi', '50.3.0.1');
  const c = await login('coach', '50.3.0.2');
  assert.equal((await call('/api/absences', { cookie: m.cookie, body: { training_id: sid, kind: 'sakit', note: 'demam' } })).status, 201);
  assert.equal((await call('/api/absences', { cookie: c.cookie, body: { training_id: sid, kind: 'izin' } })).status, 201);
  const mine = (await call('/api/absences/mine', { cookie: m.cookie })).data.find((x) => x.title && x.note === 'demam');
  assert.deepEqual([mine.kind, mine.status], ['sakit', 'pending']);
  const cm = (await call('/api/absences/mine', { cookie: c.cookie })).data;
  assert.ok(cm.length >= 1 && cm.every((x) => x.note !== 'demam'));       // hanya milik sendiri
  assert.equal((await call('/api/absences/mine')).status, 401);
  const p = await login('ibu', '50.3.0.3');
  assert.equal((await call('/api/absences/mine', { cookie: p.cookie })).status, 403);
  await db.prepare('DELETE FROM absences WHERE training_id=490').run();
});

test('izin/sakit: akun parent lama tidak bisa mengajukan', async () => {
  const sid = 402; await mkTrainingAt(sid, nowS() + DAY);
  const p = await login('ibu', '50.2.0.1');
  assert.equal((await call('/api/absences', { cookie: p.cookie, body: { training_id: sid, kind: 'sakit', user_id: 2 } })).status, 403);
  assert.equal((await call('/api/absence-options?user_id=2', { cookie: p.cookie })).status, 403);
  assert.equal((await call('/api/absences/pending', { cookie: p.cookie })).status, 403);
});

test('izin/sakit: sesi harus untuk kelas anggota, dalam batas waktu, dan belum hadir', async () => {
  const k = await login('kiki', '50.3.0.1');           // KU13
  const post = (body, cookie = k.cookie) => call('/api/absences', { cookie, body });
  await mkTrainingAt(403, nowS() + DAY, [G.KU14]);
  assert.equal((await post({ training_id: 403, kind: 'izin' })).status, 400);                   // kelas lain
  const old = (d) => nowS() - d * DAY - 7200;            // mulai d hari lalu (selesai ~d hari lalu - 0)
  await mkTrainingAt(404, old(8)); await mkTrainingAt(405, old(5));
  assert.equal((await post({ training_id: 404, kind: 'izin' })).status, 400);                   // lewat 7 hari
  assert.equal((await post({ training_id: 405, kind: 'izin' })).status, 201);                   // masih boleh (lapor terlambat)
  await mkTrainingAt(406, nowS() - 3600); await mkAttend(406, 60, nowS() - 3000);
  assert.equal((await post({ training_id: 406, kind: 'izin' })).status, 409);                   // sudah hadir
  const ids = (await call('/api/absence-options', { cookie: k.cookie })).data.sessions.map((x) => x.id);
  assert.ok(ids.includes(405) && !ids.includes(404) && !ids.includes(403));
  await db.prepare('DELETE FROM absences WHERE training_id IN (405)').run();
});

test('izin/sakit: staf mencatat langsung; batas wewenang coach dan admin', async () => {
  const sid = 407; await mkTrainingAt(sid, nowS() + DAY);
  const c = await login('coach', '50.4.0.1');
  const a = await adminLogin('50.4.0.2');
  const post = (body, cookie) => call('/api/absences', { cookie, body });
  const direct = await post({ training_id: sid, kind: 'sakit', user_id: 2, note: 'dari orang tua via WA' }, c.cookie);
  assert.deepEqual([direct.status, direct.data.status], [201, 'approved']);                    // langsung disetujui
  assert.equal((await call('/api/absence-options?user_id=2', { cookie: c.cookie })).data.sessions.find((x) => x.id === sid).absence_status, 'approved');
  assert.equal((await post({ training_id: sid, kind: 'izin', user_id: 63 }, c.cookie)).status, 403);  // coach lain: hanya admin
  assert.equal((await post({ training_id: sid, kind: 'izin', user_id: 3 }, c.cookie)).status, 404);   // parent bukan anggota
  const self = await post({ training_id: sid, kind: 'izin' }, c.cookie);                       // coach untuk dirinya -> pending
  assert.deepEqual([self.status, self.data.status], [201, 'pending']);
  const coachPending = (await call('/api/absences/pending', { cookie: a.cookie })).data.find((x) => x.user_name === 'coach');
  assert.ok(coachPending, 'admin melihat pengajuan coach');
  assert.ok(!(await call('/api/absences/pending', { cookie: c.cookie })).data.some((x) => x.user_role === 'coach'), 'coach tidak melihat pengajuan coach');
  assert.equal((await call(`/api/absences/${coachPending.id}/decide`, { cookie: c.cookie, body: { decision: 'approve' } })).status, 403); // tak bisa menyetujui diri
  assert.equal((await call(`/api/absences/${coachPending.id}/decide`, { cookie: a.cookie, body: { decision: 'approve' } })).status, 200);
  assert.ok((await post({ training_id: sid, kind: 'izin', user_id: 63 }, a.cookie)).status === 201); // admin untuk coach lain
  assert.ok((await post({ training_id: sid, kind: 'izin' }, a.cookie)).status >= 400);        // admin tidak punya absensi
  // daftar anggota untuk formulir staf
  assert.equal((await call('/api/members', { cookie: (await login('budi', '50.4.0.3')).cookie })).status, 403);
  const mem = (await call('/api/members', { cookie: c.cookie })).data;
  assert.ok(mem.length > 0 && mem.every((x) => ['member', 'coach'].includes(x.role)));
});

test('izin/sakit: hadir (check-in) menggugurkan izin/sakit pada sesi yang sama', async () => {
  const c = await login('coach', '50.5.0.1');
  const t = await call('/api/trainings', { cookie: c.cookie, body: { title: 'Hari ini', lat: -6.2, lng: 106.8, radius_m: 200, starts_at: nowS(), ends_at: nowS() + 3600 } });
  const m = await login('nono', '50.5.0.2');
  assert.equal((await call('/api/absences', { cookie: m.cookie, body: { training_id: t.data.id, kind: 'izin' } })).status, 201);
  const { makeToken } = await import('../src/qrtoken.js');
  const token = await makeToken(env.QR_SECRET, t.data.id);
  assert.equal((await call('/api/checkin', { cookie: m.cookie, body: { token, lat: -6.2, lng: 106.8, accuracy: 5 } })).status, 200);
  assert.equal((await db.prepare('SELECT count(*) c FROM absences WHERE training_id=? AND user_id=62').bind(t.data.id).first()).c, 0);
});

test('izin/sakit: wajib login', async () => {
  for (const path of ['/api/absence-options', '/api/absences/pending', '/api/members'])
    assert.equal((await call(path)).status, 401);
  assert.equal((await call('/api/absences', { body: { training_id: 1, kind: 'izin' } })).status, 401);
});

// ---- Nomor WhatsApp dan lupa password ----
const outbox = [];
env.WA_PROVIDER = 'memory'; env.WA_OUTBOX = outbox;
const reqReset = (username, ip) => call('/api/password-reset/request', { body: { username }, ip });
const confirmReset = (body, ip) => call('/api/password-reset/confirm', { body, ip });
const lastCode = () => outbox.at(-1).text.match(/: (\d{6})\./)[1];

test('signup: nomor WhatsApp wajib, dinormalisasi ke 628...', async () => {
  const base = { name: 'N', password: 'rahasia123', role: 'member', group_id: 7 };
  const raw = (b, ip) => call('/api/signup', { body: b, ip });
  assert.equal((await raw({ ...base, username: 'wa1' }, '60.0.0.1')).status, 400);                   // tanpa nomor
  assert.equal((await raw({ ...base, username: 'wa1', phone: '12345' }, '60.0.0.1')).status, 400);   // tidak valid
  assert.equal((await raw({ ...base, username: 'wa1', phone: 'abc08123' }, '60.0.0.1')).status, 400);
  assert.equal((await raw({ ...base, username: 'wa1', phone: '+62 812-3456-7890' }, '60.0.0.1')).status, 201);
  assert.equal((await raw({ ...base, username: 'wa2', phone: '0812 3456 7891' }, '60.0.0.1')).status, 201);
  assert.equal((await db.prepare("SELECT phone FROM users WHERE username='wa1'").first()).phone, '6281234567890');
  assert.equal((await db.prepare("SELECT phone FROM users WHERE username='wa2'").first()).phone, '6281234567891');
});

test('lupa password: kode terkirim, password berubah, sesi lama keluar, kode sekali pakai', async () => {
  await db.prepare("UPDATE users SET phone='6281111111111' WHERE username='budi'").run();
  const old = await login('budi', '61.0.0.1');
  assert.equal((await call('/api/me', { cookie: old.cookie })).status, 200);
  const r = await reqReset('budi', '61.0.0.2');
  assert.equal(r.status, 200);
  assert.deepEqual([outbox.at(-1).phone, /Kode reset/.test(outbox.at(-1).text)], ['6281111111111', true]);
  const code = lastCode();
  assert.equal((await confirmReset({ username: 'budi', code: '000000', password: 'baru12345' }, '61.0.0.2')).status, 400); // salah
  assert.equal((await confirmReset({ username: 'budi', code, password: 'pendek' }, '61.0.0.2')).status, 400);            // password lemah
  assert.equal((await confirmReset({ username: 'budi', code, password: 'baru12345' }, '61.0.0.2')).status, 200);
  assert.equal((await call('/api/me', { cookie: old.cookie })).status, 401);                    // sesi lama dicabut
  assert.equal((await call('/api/login', { body: { username: 'budi', password: 'password123' }, ip: '61.0.0.3' })).status, 401);
  assert.equal((await call('/api/login', { body: { username: 'budi', password: 'baru12345' }, ip: '61.0.0.3' })).status, 200);
  assert.equal((await confirmReset({ username: 'budi', code, password: 'lain123456' }, '61.0.0.2')).status, 400);        // sekali pakai
  await db.prepare("UPDATE users SET password_hash=? WHERE username='budi'").bind(pwHash).run();
});

test('lupa password: tidak membocorkan akun, tanpa nomor/pending tidak dikirimi', async () => {
  const before = outbox.length;
  const a = await reqReset('tidak-ada', '62.0.0.1');
  const b = await reqReset('coach', '62.0.0.2');        // aktif tapi belum punya nomor
  const c = await reqReset('wa1', '62.0.0.3');          // pending
  assert.deepEqual([a.status, b.status, c.status], [200, 200, 200]);
  assert.deepEqual(a.data, b.data); assert.deepEqual(a.data, c.data);   // jawaban identik
  assert.equal(outbox.length, before);
});

test('lupa password: kode kedaluwarsa, salah 5 kali hangus, permintaan dibatasi', async () => {
  await db.prepare("UPDATE users SET phone='6281111111112' WHERE username='coach'").run();
  await reqReset('coach', '63.0.0.1');
  const good = lastCode();
  await db.prepare("UPDATE password_resets SET expires_at=1").run();
  assert.equal((await confirmReset({ username: 'coach', code: good, password: 'baru12345' }, '63.0.0.2')).status, 400);   // kedaluwarsa
  await reqReset('coach', '63.0.0.1');
  const code = lastCode();
  const wrong = code === '123456' ? '654321' : '123456';
  for (let i = 0; i < 5; i++) await confirmReset({ username: 'coach', code: wrong, password: 'baru12345' }, `63.1.0.${i}`); // IP berbeda: lolos pembatas IP
  assert.equal((await confirmReset({ username: 'coach', code, password: 'baru12345' }, '63.0.0.9')).status, 400);          // kode sudah hangus
  assert.equal((await reqReset('coach', '63.0.0.1')).status, 429);                                                          // permintaan ke-4
});

test('lupa password: pengirim gagal -> kode dibuang; tanpa penyedia -> tidak ada kode', async () => {
  await db.prepare("UPDATE users SET phone='6281111111113' WHERE username='ibu'").run();
  const saved = env.WA_PROVIDER;
  env.WA_PROVIDER = 'fonnte'; delete env.WA_TOKEN;               // tidak terkonfigurasi
  await db.prepare('DELETE FROM password_resets').run();
  assert.equal((await reqReset('ibu', '64.0.0.1')).status, 200);
  assert.equal((await db.prepare('SELECT count(*) c FROM password_resets').first()).c, 0);
  env.WA_PROVIDER = saved;
});

test('ganti nomor WhatsApp sendiri: wajib password saat ini', async () => {
  const m = await login('budi', '65.0.0.1');
  const set = (body) => call('/api/me/phone', { cookie: m.cookie, body, ip: '65.0.0.1' });
  assert.equal((await call('/api/me/phone', { body: { phone: '081234567890', password: 'password123' } })).status, 401);
  assert.equal((await set({ phone: '081234567890', password: 'salah-salah' })).status, 401);
  assert.equal((await set({ phone: '12345', password: 'password123' })).status, 400);
  assert.equal((await set({ phone: '0899 1111 2222', password: 'password123' })).status, 200);
  assert.equal((await db.prepare("SELECT phone FROM users WHERE username='budi'").first()).phone, '6289911112222');
  assert.equal((await call('/api/me', { cookie: m.cookie })).data.has_phone, 1);
});

// ---- Bantuan admin: password sementara, nomor WA, ganti password sendiri ----
test('admin: password sementara, sesi lama keluar, hanya member/coach aktif; nomor WA', async () => {
  const a = await adminLogin('70.0.0.1');
  const old = await login('budi', '70.0.0.2');
  const r = await call('/api/users/2/reset-password', { cookie: a.cookie, body: {} });
  assert.equal(r.status, 200);
  assert.match(r.data.password, /^[A-Za-z0-9]{10}$/);
  assert.equal((await call('/api/me', { cookie: old.cookie })).status, 401);                       // sesi lama dicabut
  assert.equal((await call('/api/login', { body: { username: 'budi', password: 'password123' }, ip: '70.0.0.3' })).status, 401);
  assert.equal((await call('/api/login', { body: { username: 'budi', password: r.data.password }, ip: '70.0.0.3' })).status, 200);
  const r2 = await call('/api/users/2/reset-password', { cookie: a.cookie, body: {} });
  assert.notEqual(r2.data.password, r.data.password);                                              // acak tiap kali
  // hak akses dan sasaran
  const m = await login('coach', '70.0.0.4');
  assert.equal((await call('/api/users/2/reset-password', { cookie: m.cookie, body: {} })).status, 403);
  assert.equal((await call('/api/users/2/reset-password', { body: {} })).status, 401);
  assert.equal((await call('/api/users/1/reset-password', { cookie: a.cookie, body: {} })).status, 404);    // admin tak bisa lewat sini
  assert.equal((await call('/api/users/9999/reset-password', { cookie: a.cookie, body: {} })).status, 404);
  // nomor WA oleh admin
  assert.equal((await call('/api/users/2/phone', { cookie: a.cookie, body: { phone: '12' } })).status, 400);
  assert.equal((await call('/api/users/2/phone', { cookie: a.cookie, body: { phone: '0812 0000 1111' } })).status, 200);
  assert.equal((await db.prepare("SELECT phone FROM users WHERE id=2").first()).phone, '6281200001111');
  assert.equal((await call('/api/users/2/phone', { cookie: m.cookie, body: { phone: '0812 0000 1111' } })).status, 403);
  assert.equal((await call('/api/users', { cookie: a.cookie })).data.find((u) => u.id === 2).has_phone, true);
  await db.prepare("UPDATE users SET password_hash=? WHERE username='budi'").bind(pwHash).run();
});

test('ganti password sendiri: butuh password saat ini; perangkat lain keluar', async () => {
  const d1 = await login('budi', '71.0.0.1');
  const d2 = await login('budi', '71.0.0.2');
  const ch = (cookie, body) => call('/api/me/password', { cookie, body, ip: '71.0.0.9' });
  assert.equal((await ch(d1.cookie, { password: 'salah', new_password: 'baru-12345' })).status, 401);
  assert.equal((await ch(d1.cookie, { password: 'password123', new_password: 'pendek' })).status, 400);
  assert.equal((await ch(undefined, { password: 'password123', new_password: 'baru-12345' })).status, 401);
  assert.equal((await ch(d1.cookie, { password: 'password123', new_password: 'baru-12345' })).status, 200);
  assert.equal((await call('/api/me', { cookie: d1.cookie })).status, 200);   // perangkat ini tetap masuk
  assert.equal((await call('/api/me', { cookie: d2.cookie })).status, 401);   // perangkat lain keluar
  assert.equal((await call('/api/login', { body: { username: 'budi', password: 'baru-12345' }, ip: '71.0.0.3' })).status, 200);
  await db.prepare("UPDATE users SET password_hash=? WHERE username='budi'").bind(pwHash).run();
});

// ---- Anggota keluar: nonaktifkan, aktifkan kembali, hapus permanen ----
test('anggota keluar: nonaktif tak bisa login/muncul di laporan; hapus permanen hanya member nonaktif', async () => {
  await db.prepare("INSERT INTO users (id,username,name,role,password_hash,active_since) VALUES (80,'keluar','Keluar','member',?,1),(81,'pelatihlama','Pelatih Lama','coach',?,1)").bind(pwHash, pwHash).run();
  const sid = 480; await mkTrainingAt(sid, nowS() - 7200);
  await db.prepare('INSERT INTO attendance (training_id,user_id,checked_at,lat,lng,accuracy_m,distance_m) VALUES (?,?,?,?,?,?,?)').bind(sid, 80, nowS(), 0, 0, 5, 5).run();
  const a = await adminLogin('72.0.0.1');
  const k = await login('keluar', '72.0.0.2');
  const act = (id, what, cookie = a.cookie) => call(`/api/users/${id}/${what}`, { cookie, body: {} });
  // hak akses
  assert.equal((await act(80, 'deactivate', k.cookie)).status, 403);
  assert.equal((await act(1, 'deactivate')).status, 404);                       // admin tak bisa dinonaktifkan
  assert.equal((await act(80, 'delete')).status, 409);                          // harus nonaktif dulu
  assert.equal((await act(80, 'reactivate')).status, 409);                      // belum nonaktif
  // nonaktifkan
  assert.equal((await act(80, 'deactivate')).status, 200);
  assert.equal((await act(80, 'deactivate')).status, 409);
  assert.equal((await call('/api/me', { cookie: k.cookie })).status, 401);      // sesi dicabut
  assert.equal((await call('/api/login', { body: { username: 'keluar', password: 'password123' }, ip: '72.0.0.3' })).status, 403);
  const rep = (await call('/api/reports/monthly?month=' + new Date().toISOString().slice(0, 7), { cookie: a.cookie })).data;
  assert.ok(!rep.rows.some((x) => x.id === 80));                                // tak masuk laporan
  const list = (await call('/api/users', { cookie: a.cookie })).data.find((u) => u.id === 80);
  assert.ok(list.left_at);                                                      // masih ada di daftar admin
  assert.equal((await call('/api/absence-options?user_id=80', { cookie: a.cookie })).status, 404);
  assert.equal((await db.prepare('SELECT count(*) c FROM attendance WHERE user_id=80').first()).c, 1); // riwayat tetap
  // aktifkan kembali
  assert.equal((await act(80, 'reactivate')).status, 200);
  assert.equal((await call('/api/login', { body: { username: 'keluar', password: 'password123' }, ip: '72.0.0.4' })).status, 200);
  // hapus permanen: member nonaktif saja; coach tidak
  assert.equal((await act(80, 'deactivate')).status, 200);
  assert.equal((await act(81, 'deactivate')).status, 200);
  assert.equal((await act(81, 'delete')).status, 400);
  assert.equal((await act(80, 'delete')).status, 200);
  assert.equal((await db.prepare('SELECT count(*) c FROM users WHERE id=80').first()).c, 0);
  assert.equal((await db.prepare('SELECT count(*) c FROM attendance WHERE user_id=80').first()).c, 0);
  assert.equal((await act(80, 'delete')).status, 404);
});

// ---- Peran staff (pengurus): role 'member' + penanda staff ----
test('staff: daftar tanpa kelas, disetujui, absen di sesi kelas mana pun, tampil sebagai staff, tanpa hak kelola', async () => {
  const sg = (b, ip) => call('/api/signup', { body: { phone: '081234567890', password: 'rahasia123', ...b }, ip });
  assert.equal((await sg({ username: 'stf1', name: 'Pengurus', role: 'staff' }, '81.0.0.1')).status, 201);      // tanpa kelas
  assert.equal((await sg({ username: 'stf2', name: 'X', role: 'coach' }, '81.0.0.1')).status, 400);             // coach/admin tetap lewat admin
  assert.equal((await sg({ username: 'stf3', name: 'X', role: 'admin' }, '81.0.0.1')).status, 400);
  assert.equal((await sg({ username: 'stf4', name: 'X', role: 'member' }, '81.0.0.1')).status, 400);            // member tetap wajib kelas
  const a = await adminLogin('81.0.0.2');
  const pend = (await call('/api/users', { cookie: a.cookie })).data.find((u) => u.username === 'stf1');
  assert.deepEqual([pend.role, pend.status], ['staff', 'pending']);
  assert.equal((await call(`/api/users/${pend.id}/approve`, { cookie: a.cookie, body: {} })).status, 200);
  // admin membuat staff langsung aktif
  assert.equal((await call('/api/users', { cookie: a.cookie, body: { username: 'stf5', name: 'S5', role: 'staff', password: 'rahasia123' } })).status, 201);
  assert.equal((await call('/api/users', { cookie: a.cookie })).data.find((u) => u.username === 'stf5').role, 'staff');
  // absen di sesi yang menarget kelas tertentu (member tanpa kelas akan ditolak)
  const c = await login('coach', '81.0.0.3');
  const now = Math.floor(Date.now() / 1000);
  const t = await call('/api/trainings', { cookie: c.cookie, body: { title: 'KU14 saja', lat: -6.2, lng: 106.8, radius_m: 200, starts_at: now, ends_at: now + 3600, group_ids: [G.KU14] } });
  const { makeToken } = await import('../src/qrtoken.js');
  const body = { token: await makeToken(env.QR_SECRET, t.data.id), lat: -6.2, lng: 106.8, accuracy: 5 };
  const s = await call('/api/login', { body: { username: 'stf1', password: 'rahasia123' }, ip: '81.0.0.4' });
  assert.equal(s.status, 200);
  assert.equal((await call('/api/checkin', { cookie: s.cookie, body })).status, 200);
  const nono = await login('nono', '81.0.0.5');
  assert.equal((await call('/api/checkin', { cookie: nono.cookie, body })).status, 403);   // pembanding: member tanpa kelas ditolak
  assert.equal((await call('/api/me', { cookie: s.cookie })).data.staff, 1);
  // tanpa hak kelola
  for (const [path, req] of [['/api/trainings', { body: { title: 'x' } }], ['/api/users', { body: {} }], ['/api/reports/monthly?month=2026-01', {}], ['/api/members', {}]])
    assert.equal((await call(path, { cookie: s.cookie, ...req })).status, 403, path);
  // daftar absen sesi dan laporan memberi label staff
  const att = (await call(`/api/trainings/${t.data.id}/attendance`, { cookie: c.cookie })).data;
  assert.ok(att.some((r) => r.name === 'Pengurus' && r.role === 'staff'));
  const month = new Date().toISOString().slice(0, 7);
  const rep = (await call(`/api/reports/monthly?month=${month}`, { cookie: a.cookie })).data.rows.find((r) => r.name === 'Pengurus');
  assert.equal(rep.role, 'staff');
});

// ---- Bukti izin/sakit ----
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const b64 = (s) => Buffer.from(s).toString('base64');

test('bukti izin/sakit: unggah, validasi isi file, hak lihat, penggantian, dan terhapus bersama pengajuan', async () => {
  const sid = 495; await mkTrainingAt(sid, nowS() + DAY);
  const m = await login('budi', '90.0.0.1');
  const other = await login('kiki', '90.0.0.2');
  const c = await login('coach', '90.0.0.3');
  const a = await adminLogin('90.0.0.4');
  const made = await call('/api/absences', { cookie: m.cookie, body: { training_id: sid, kind: 'sakit', note: 'demam' } });
  assert.equal(made.status, 201); assert.ok(Number.isInteger(made.data.id));
  const id = made.data.id;
  const up = (body, cookie = m.cookie) => call(`/api/absences/${id}/proof`, { cookie, body });
  // validasi
  assert.equal((await up({ data: b64('ini hanya teks biasa') })).status, 400);               // bukan gambar/PDF
  assert.equal((await up({ data: b64('<script>alert(1)</script>'), mime: 'image/png' })).status, 400); // klaim mime diabaikan
  assert.equal((await up({ data: '!!!' })).status, 400);
  assert.equal((await up({})).status, 400);
  assert.equal((await up({ data: Buffer.alloc(800_000, 1).toString('base64') })).status, 400);        // terlalu besar
  assert.equal((await call(`/api/absences/${id}/proof`, { body: { data: PNG } })).status, 401);
  assert.equal((await up({ data: PNG }, other.cookie)).status, 403);                           // orang lain tak boleh
  // unggah
  assert.equal((await up({ data: PNG })).status, 201);
  const list = (await call('/api/absences/mine', { cookie: m.cookie })).data.find((x) => x.id === id);
  assert.equal(!!list.has_proof, true);
  // lihat: pemilik, coach (member), admin ya; orang lain tidak
  const view = (cookie) => call(`/api/absences/${id}/proof`, { cookie });
  const raw = await worker.fetch(new Request(`https://x.test/api/absences/${id}/proof`, { headers: { Cookie: m.cookie, 'CF-Connecting-IP': '90.0.0.1' } }), env);
  assert.equal(raw.status, 200);
  assert.equal(raw.headers.get('content-type'), 'image/png');
  assert.equal(raw.headers.get('x-content-type-options'), 'nosniff');
  assert.match(raw.headers.get('content-security-policy'), /sandbox/);
  assert.equal(Buffer.from(await raw.arrayBuffer()).toString('base64'), PNG);                  // isi utuh
  const asStatus = async (cookie) => (await worker.fetch(new Request(`https://x.test/api/absences/${id}/proof`, { headers: { Cookie: cookie, 'CF-Connecting-IP': '90.0.0.9' } }), env)).status;
  assert.equal(await asStatus(c.cookie), 200);
  assert.equal(await asStatus(a.cookie), 200);
  assert.equal(await asStatus(other.cookie), 403);
  // pengganti: PDF disajikan sebagai unduhan
  assert.equal((await up({ data: b64('%PDF-1.4\n%tes\n') })).status, 201);
  const pdf = await worker.fetch(new Request(`https://x.test/api/absences/${id}/proof`, { headers: { Cookie: m.cookie, 'CF-Connecting-IP': '90.0.0.1' } }), env);
  assert.equal(pdf.headers.get('content-type'), 'application/pdf');
  assert.match(pdf.headers.get('content-disposition'), /^attachment/);
  // setelah disetujui: pemohon tak bisa mengganti, coach bisa
  assert.equal((await call(`/api/absences/${id}/decide`, { cookie: c.cookie, body: { decision: 'approve' } })).status, 200);
  assert.equal((await up({ data: PNG })).status, 403);
  assert.equal((await up({ data: PNG }, c.cookie)).status, 201);
  // coach tidak boleh melihat bukti coach lain; admin boleh
  const cs = 496; await mkTrainingAt(cs, nowS() + DAY);
  await db.prepare("INSERT INTO users (id,username,name,role,password_hash,active_since) VALUES (95,'coach2','Coach Dua','coach',?,1)").bind(pwHash).run();
  const c2 = await login('coach2', '90.0.0.5');
  const cm = await call('/api/absences', { cookie: c2.cookie, body: { training_id: cs, kind: 'sakit' } });
  assert.equal((await call(`/api/absences/${cm.data.id}/proof`, { cookie: c2.cookie, body: { data: PNG } })).status, 201);
  const peek = async (cookie) => (await worker.fetch(new Request(`https://x.test/api/absences/${cm.data.id}/proof`, { headers: { Cookie: cookie, 'CF-Connecting-IP': '90.0.0.9' } }), env)).status;
  assert.equal(await peek(c.cookie), 403);
  assert.equal(await peek(a.cookie), 200);
  // dibatalkan -> bukti ikut terhapus
  assert.equal((await call(`/api/absences/${cm.data.id}/cancel`, { cookie: c2.cookie, body: {} })).status, 200);
  assert.equal((await db.prepare('SELECT count(*) c FROM absence_proofs WHERE absence_id=?').bind(cm.data.id).first()).c, 0);
  assert.equal((await call(`/api/absences/99999/proof`, { cookie: a.cookie })).status, 404);
  await db.prepare('DELETE FROM absences WHERE training_id IN (495,496)').run();
});

test('status WhatsApp: hanya admin, tanpa membocorkan token', async () => {
  const a = await adminLogin('71.0.0.1');
  const r = await call('/api/wa-status', { cookie: a.cookie });
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.data).sort(), ['has_token', 'provider', 'ready']);
  const m = await login('budi', '71.0.0.2');
  assert.equal((await call('/api/wa-status', { cookie: m.cookie })).status, 403);
  assert.equal((await call('/api/wa-status')).status, 401);
});

test('foto profil: sign up opsional, divalidasi, admin ganti/hapus, hak lihat dibatasi', async () => {
  const b64 = (bytes, n = 200) => Buffer.from([...bytes, ...new Array(n).fill(7)]).toString('base64');
  const JPG = b64([0xff, 0xd8, 0xff, 0xe0]);
  // tidak valid: PDF, teks, terlalu besar -> 400 dan akun tidak dibuat
  const bad = [b64([0x25, 0x50, 0x44, 0x46]), Buffer.from('bukan gambar').toString('base64'), b64([0xff, 0xd8, 0xff], 160_000)];
  for (const [i, avatar] of bad.entries())
    assert.equal((await signup({ username: `fotobad${i}`, name: 'X', role: 'member', password: 'rahasia123', group_id: 7, avatar }, `90.0.0.${i}`)).status, 400);
  assert.equal(await db.prepare("SELECT count(*) c FROM users WHERE username LIKE 'fotobad%'").first('c'), 0);
  // valid
  assert.equal((await signup({ username: 'fotook', name: 'Foto OK', role: 'member', password: 'rahasia123', group_id: 7, avatar: JPG }, '90.0.0.9')).status, 201);
  assert.equal((await signup({ username: 'tanpafoto', name: 'Tanpa', role: 'staff', password: 'rahasia123' }, '90.0.0.10')).status, 201);
  const a = (await adminLogin('90.0.2.1')).cookie;
  const users = (await call('/api/users', { cookie: a })).data;
  const ok = users.find((u) => u.username === 'fotook'), none = users.find((u) => u.username === 'tanpafoto');
  assert.deepEqual([ok.has_avatar, none.has_avatar], [true, false]);
  const get = (id, cookie) => worker.fetch(new Request(`https://x.test/api/users/${id}/avatar`, { headers: { Cookie: cookie } }), env);
  const g = await get(ok.id, a);
  assert.equal(g.status, 200);
  assert.equal(g.headers.get('content-type'), 'image/jpeg');
  assert.equal(g.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await get(none.id, a)).status, 404);
  // admin mengunggah untuk akun tanpa foto (pending juga boleh), format salah ditolak
  assert.equal((await call(`/api/users/${none.id}/avatar`, { cookie: a, body: { data: bad[0] } })).status, 400);
  assert.equal((await call(`/api/users/${none.id}/avatar`, { cookie: a, body: { data: JPG } })).status, 201);
  assert.equal((await get(none.id, a)).status, 200);
  // coach boleh melihat; member hanya fotonya sendiri; tanpa login ditolak
  const c = await login('coach', '90.0.1.1');
  assert.equal((await get(ok.id, c.cookie)).status, 200);
  const m = await login('budi', '90.0.1.2');
  assert.equal((await get(ok.id, m.cookie)).status, 403);
  assert.equal((await call(`/api/users/${none.id}/avatar`, { cookie: m.cookie, body: { data: JPG } })).status, 403);
  assert.equal((await call(`/api/users/${none.id}/avatar`, { cookie: c.cookie, body: { data: JPG } })).status, 403);
  assert.equal((await call(`/api/users/${ok.id}/avatar`)).status, 401);
  // hapus
  assert.equal((await call(`/api/users/${none.id}/avatar-remove`, { cookie: a, body: {} })).status, 200);
  assert.equal((await get(none.id, a)).status, 404);
  // admin bukan target (hanya member/coach)
  assert.equal((await call('/api/users/1/avatar', { cookie: a, body: { data: JPG } })).status, 404);
});
