import { config } from './config.js';
import { distanceM, validCoord } from './geo.js';
import { verifyToken } from './qrtoken.js';

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/** Aturan absen: QR valid + dalam jadwal + dalam radius + akurasi GPS cukup + belum absen. */
export async function checkIn({ db, secret, user, token, lat, lng, accuracy, nowMs = Date.now() }) {
  if (!['member', 'coach'].includes(user.role)) throw new HttpError(403, 'Hanya member dan coach yang bisa absen');
  if (!validCoord(lat, lng) || !Number.isFinite(accuracy) || accuracy < 0) throw new HttpError(400, 'Data lokasi tidak valid');

  const trainingId = await verifyToken(secret, token, nowMs);
  if (!trainingId) throw new HttpError(400, 'QR tidak valid atau sudah kedaluwarsa');
  const t = await db.prepare('SELECT * FROM trainings WHERE id=?').bind(trainingId).first();
  if (!t) throw new HttpError(404, 'Sesi latihan tidak ditemukan');

  const now = Math.floor(nowMs / 1000);
  if (now < t.starts_at - config.checkinOpenBeforeMin * 60) throw new HttpError(400, 'Absen belum dibuka');
  if (now > t.ends_at) throw new HttpError(400, 'Sesi latihan sudah berakhir');

  // Sesi yang menarget kelas: member harus terdaftar di salah satunya. Coach dan staff (pengurus) tidak dibatasi.
  if (user.role === 'member' && !user.staff) {
    const target = (await db.prepare(`SELECT g.id, g.name FROM training_groups tg JOIN class_groups g ON g.id=tg.group_id
      WHERE tg.training_id=? ORDER BY g.sort`).bind(t.id).all()).results;
    if (target.length) {
      const ph = target.map(() => '?').join(',');
      const mine = await db.prepare(`SELECT 1 x FROM user_groups WHERE user_id=? AND group_id IN (${ph})`)
        .bind(user.id, ...target.map((g) => g.id)).first();
      if (!mine) throw new HttpError(403, `Sesi ini untuk ${target.map((g) => g.name).join(', ')}. Anda belum terdaftar di kelas tersebut; hubungi admin.`);
    }
  }

  if (accuracy > config.maxAccuracyM)
    throw new HttpError(400, `Akurasi GPS terlalu rendah (${Math.round(accuracy)} m). Coba di tempat terbuka.`);
  const dist = distanceM(lat, lng, t.lat, t.lng);
  const radius = Math.min(t.radius_m, config.maxRadiusM);
  if (dist > radius) throw new HttpError(400, `Di luar radius lokasi (${Math.round(dist)} m, maks ${radius} m)`);

  try {
    await db.prepare(`INSERT INTO attendance (training_id,user_id,checked_at,lat,lng,accuracy_m,distance_m)
                      VALUES (?,?,?,?,?,?,?)`).bind(t.id, user.id, now, lat, lng, accuracy, dist).run();
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) throw new HttpError(409, 'Anda sudah absen di sesi ini');
    throw e;
  }
  // Hadir menggugurkan izin/sakit yang pernah diajukan untuk sesi ini.
  await db.prepare('DELETE FROM absences WHERE training_id=? AND user_id=?').bind(t.id, user.id).run();
  return { training: t.title, distance_m: Math.round(dist) };
}
