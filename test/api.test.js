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
  await db.prepare('INSERT INTO users VALUES (?,?,?,?,?)').bind(id, u, u, role, pwHash).run();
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
