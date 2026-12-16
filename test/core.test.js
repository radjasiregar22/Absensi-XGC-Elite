process.env.DB_FILE = ':memory:';
const { test } = await import('node:test');
const assert = (await import('node:assert/strict')).default;
const { distanceM } = await import('../src/geo.js');
const { makeToken, verifyToken } = await import('../src/qrtoken.js');
const { db } = await import('../src/db.js');
const { checkIn, CheckinError } = await import('../src/checkin.js');

const NOW = Date.UTC(2026, 0, 5, 10, 0, 0);
const sec = NOW / 1000;
// ~0.0009 derajat lintang ≈ 100 m
const LAT = -6.2, LNG = 106.8;

db.prepare("INSERT INTO users (id,username,name,role,password_hash) VALUES (1,'m','M','member','x'),(2,'p','P','parent','x')").run();
db.prepare('INSERT INTO trainings (id,title,lat,lng,radius_m,starts_at,ends_at,created_by) VALUES (1,?,?,?,200,?,?,1)')
  .run('Latihan', LAT, LNG, sec, sec + 3600);

const base = { user: { id: 1, role: 'member' }, lat: LAT + 0.0009, lng: LNG, accuracy: 10, nowMs: NOW };
const fails = (args, status) =>
  assert.throws(() => checkIn({ ...base, token: makeToken(1, NOW), ...args }), (e) => e instanceof CheckinError && e.status === status);

test('haversine ~100 m', () => {
  const d = distanceM(LAT, LNG, LAT + 0.0009, LNG);
  assert.ok(d > 95 && d < 105, String(d));
});

test('token: valid, kedaluwarsa, dipalsukan, sesi lain', () => {
  assert.equal(verifyToken(makeToken(1, NOW), NOW), 1);
  assert.equal(verifyToken(makeToken(1, NOW), NOW + 30_000), 1);   // jendela sebelumnya masih diterima
  assert.equal(verifyToken(makeToken(1, NOW), NOW + 90_000), null); // kedaluwarsa
  const [id, w, sig] = makeToken(1, NOW).split('.');
  assert.equal(verifyToken(`2.${w}.${sig}`, NOW), null);
  assert.equal(verifyToken(`${id}.${w}.${sig.slice(1)}x`, NOW), null);
  assert.equal(verifyToken(undefined, NOW), null);
});

test('absen: tolak di luar radius, GPS buruk, QR salah, role salah, di luar jadwal', () => {
  fails({ lat: LAT + 0.0027 }, 400);                 // ~300 m
  fails({ accuracy: 500 }, 400);
  fails({ token: 'ngawur' }, 400);
  fails({ user: { id: 2, role: 'parent' } }, 403);
  fails({ nowMs: NOW + 7200_000, token: makeToken(1, NOW + 7200_000) }, 400); // setelah selesai
  fails({ nowMs: NOW - 3600_000, token: makeToken(1, NOW - 3600_000) }, 400); // belum dibuka
  fails({ lat: NaN }, 400);
});

test('absen: sukses sekali, kedua kali ditolak', () => {
  const r = checkIn({ ...base, token: makeToken(1, NOW) });
  assert.ok(r.distance_m > 90 && r.distance_m < 110);
  fails({}, 409);
});

test('DB menolak radius > 200', () => {
  assert.throws(() => db.prepare('INSERT INTO trainings (title,lat,lng,radius_m,starts_at,ends_at,created_by) VALUES (?,?,?,?,?,?,1)')
    .run('x', 0, 0, 201, 1, 2));
});
