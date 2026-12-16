import { config } from './config.js';
import { hmac, safeEqual } from './crypto.js';

const win = (nowMs) => Math.floor(nowMs / 1000 / config.qrWindowSec);
const sign = async (secret, trainingId, w) => (await hmac(secret, `${trainingId}.${w}`)).slice(0, 22);

/** Token QR berlaku untuk satu sesi latihan dan satu jendela waktu. */
export async function makeToken(secret, trainingId, nowMs = Date.now()) {
  const w = win(nowMs);
  return `${trainingId}.${w}.${await sign(secret, trainingId, w)}`;
}

/** Mengembalikan trainingId bila valid (jendela sekarang atau sebelumnya), selain itu null. */
export async function verifyToken(secret, token, nowMs = Date.now()) {
  if (typeof token !== 'string') return null;
  const [id, w, sig] = token.split('.');
  const trainingId = Number(id), window = Number(w);
  if (!Number.isInteger(trainingId) || !Number.isInteger(window) || !sig) return null;
  const now = win(nowMs);
  if (window !== now && window !== now - 1) return null;
  return safeEqual(await sign(secret, trainingId, window), sig) ? trainingId : null;
}
