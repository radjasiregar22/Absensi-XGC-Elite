process.env.DB_FILE = ':memory:';
const { test, after } = await import('node:test');
const assert = (await import('node:assert/strict')).default;
const { app } = await import('../src/server.js');
const { db } = await import('../src/db.js');
const { hashPassword } = await import('../src/auth.js');
const { _reset } = await import('../src/ratelimit.js');

const server = app.listen(0);
after(() => server.close());
const base = () => `http://127.0.0.1:${server.address().port}/api`;
async function call(path, { body, cookie } = {}) {
  const r = await fetch(base() + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(cookie && { Cookie: cookie }) },
    body: body && JSON.stringify(body),
  });
  return { status: r.status, data: await r.json(), cookie: r.headers.get('set-cookie')?.split(';')[0] };
}
const mk = (id, u, role) => db.prepare('INSERT INTO users VALUES (?,?,?,?,?)').run(id, u, u, role, hashPassword('password123'));
mk(1, 'admin', 'admin'); mk(2, 'budi', 'member'); mk(3, 'ibu', 'parent'); mk(4, 'ibu2', 'parent');
db.prepare('INSERT INTO parent_links VALUES (3,2)').run();

test('login: 5 gagal -> 429, lalu password benar tetap diblokir', async () => {
  _reset();
  for (let i = 0; i < 5; i++) assert.equal((await call('/login', { body: { username: 'budi', password: 'salah' } })).status, 401);
  assert.equal((await call('/login', { body: { username: 'budi', password: 'password123' } })).status, 429);
  // user lain tidak ikut terblokir
  assert.equal((await call('/login', { body: { username: 'admin', password: 'password123' } })).status, 200);
});

test('parent hanya melihat anak yang tertaut', async () => {
  _reset();
  const p = await call('/login', { body: { username: 'ibu', password: 'password123' } });
  assert.equal((await call('/children', { cookie: p.cookie })).data.length, 1);
  assert.equal((await call('/children/2/attendance', { cookie: p.cookie })).status, 200);
  const q = await call('/login', { body: { username: 'ibu2', password: 'password123' } });
  assert.equal((await call('/children/2/attendance', { cookie: q.cookie })).status, 403);
  assert.equal((await call('/children/2/attendance')).status, 401);
});

test('member tidak bisa membuat sesi atau user', async () => {
  _reset();
  const m = await call('/login', { body: { username: 'budi', password: 'password123' } });
  assert.equal((await call('/trainings', { cookie: m.cookie, body: {} })).status, 403);
  assert.equal((await call('/users', { cookie: m.cookie, body: {} })).status, 403);
});
