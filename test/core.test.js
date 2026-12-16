import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { distanceM } from '../src/geo.js';
import { makeToken, verifyToken } from '../src/qrtoken.js';
import { checkIn, HttpError } from '../src/checkin.js';
import { hashPassword, checkPassword } from '../src/crypto.js';
import { freshEnv } from './helpers.js';

const { env, dispose } = await freshEnv();
after(dispose);
const db = env.DB, S = env.QR_SECRET;

const NOW = Date.UTC(2026, 0, 5, 10, 0, 0);
const sec = NOW / 1000;
const LAT = -6.2, LNG = 106.8; // 0.0009 derajat lintang ≈ 100 m

await db.prepare("INSERT INTO users (id,username,name,role,password_hash) VALUES (1,'m','M','member','x'),(2,'p','P','parent','x')").run();
await db.prepare('INSERT INTO trainings (id,title,lat,lng,radius_m,starts_at,ends_at,created_by) VALUES (1,?,?,?,200,?,?,1)')
  .bind('Latihan', LAT, LNG, sec, sec + 3600).run();

const base = { db, secret: S, user: { id: 1, role: 'member' }, lat: LAT + 0.0009, lng: LNG, accuracy: 10, nowMs: NOW };
const fails = async (args, status) => {
  const a = { ...base, token: await makeToken(S, 1, args.nowMs ?? NOW), ...args };
  await assert.rejects(checkIn(a), (e) => e instanceof HttpError && e.status === status);
};

test('haversine ~100 m', () => {
  const d = distanceM(LAT, LNG, LAT + 0.0009, LNG);
  assert.ok(d > 95 && d < 105, String(d));
});

test('password hash: benar, salah, format asing', async () => {
  const h = await hashPassword('password123');
  assert.ok(await checkPassword('password123', h));
  assert.ok(!(await checkPassword('salah', h)));
  assert.ok(!(await checkPassword('x', 'md5$1$00$00')));
});

test('token: valid, kedaluwarsa, dipalsukan, sesi lain, secret lain', async () => {
  const t = await makeToken(S, 1, NOW);
  assert.equal(await verifyToken(S, t, NOW), 1);
  assert.equal(await verifyToken(S, t, NOW + 30_000), 1);   // jendela sebelumnya masih diterima
  assert.equal(await verifyToken(S, t, NOW + 90_000), null); // kedaluwarsa
  const [, w, sig] = t.split('.');
  assert.equal(await verifyToken(S, `2.${w}.${sig}`, NOW), null);
  assert.equal(await verifyToken(S, `1.${w}.${sig.slice(1)}x`, NOW), null);
  assert.equal(await verifyToken('secret-lain', t, NOW), null);
  assert.equal(await verifyToken(S, undefined, NOW), null);
});

test('absen: tolak di luar radius, GPS buruk, QR salah, role salah, di luar jadwal', async () => {
  await fails({ lat: LAT + 0.0027 }, 400);  // ~300 m
  await fails({ accuracy: 500 }, 400);
  await fails({ token: 'ngawur' }, 400);
  await fails({ user: { id: 2, role: 'parent' } }, 403);
  await fails({ nowMs: NOW + 7200_000 }, 400); // setelah selesai
  await fails({ nowMs: NOW - 3600_000 }, 400); // belum dibuka
  await fails({ lat: NaN }, 400);
});

test('absen: sukses sekali, kedua kali ditolak', async () => {
  const r = await checkIn({ ...base, token: await makeToken(S, 1, NOW) });
  assert.ok(r.distance_m > 90 && r.distance_m < 110);
  await fails({}, 409);
});

test('DB menolak radius > 200', async () => {
  await assert.rejects(db.prepare('INSERT INTO trainings (title,lat,lng,radius_m,starts_at,ends_at,created_by) VALUES (?,?,?,?,?,?,1)')
    .bind('x', 0, 0, 201, 1, 2).run());
});
