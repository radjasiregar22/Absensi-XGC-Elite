import { db } from './db.js';
import { config } from './config.js';
import { distanceM, validCoord } from './geo.js';
import { verifyToken } from './qrtoken.js';

export class CheckinError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/** Aturan absen: QR valid + dalam jadwal + dalam radius + akurasi GPS cukup + belum absen. */
export function checkIn({ user, token, lat, lng, accuracy, nowMs = Date.now() }) {
  if (!['member', 'coach'].includes(user.role))
    throw new CheckinError(403, 'Hanya member dan coach yang bisa absen');
  if (!validCoord(lat, lng) || !Number.isFinite(accuracy) || accuracy < 0)
    throw new CheckinError(400, 'Data lokasi tidak valid');

  const trainingId = verifyToken(token, nowMs);
  if (!trainingId) throw new CheckinError(400, 'QR tidak valid atau sudah kedaluwarsa');
  const t = db.prepare('SELECT * FROM trainings WHERE id=?').get(trainingId);
  if (!t) throw new CheckinError(404, 'Sesi latihan tidak ditemukan');

  const now = Math.floor(nowMs / 1000);
  if (now < t.starts_at - config.checkinOpenBeforeMin * 60) throw new CheckinError(400, 'Absen belum dibuka');
  if (now > t.ends_at) throw new CheckinError(400, 'Sesi latihan sudah berakhir');

  if (accuracy > config.maxAccuracyM)
    throw new CheckinError(400, `Akurasi GPS terlalu rendah (${Math.round(accuracy)} m). Coba di tempat terbuka.`);
  const dist = distanceM(lat, lng, t.lat, t.lng);
  const radius = Math.min(t.radius_m, config.maxRadiusM);
  if (dist > radius)
    throw new CheckinError(400, `Di luar radius lokasi (${Math.round(dist)} m, maks ${radius} m)`);

  try {
    db.prepare(`INSERT INTO attendance (training_id,user_id,checked_at,lat,lng,accuracy_m,distance_m)
                VALUES (?,?,?,?,?,?,?)`).run(t.id, user.id, now, lat, lng, accuracy, dist);
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) throw new CheckinError(409, 'Anda sudah absen di sesi ini');
    throw e;
  }
  return { training: t.title, distance_m: Math.round(dist) };
}
