import { createHmac, timingSafeEqual } from 'node:crypto';
import { config } from './config.js';

const win = (nowMs) => Math.floor(nowMs / 1000 / config.qrWindowSec);
const sign = (trainingId, w) =>
  createHmac('sha256', config.qrSecret).update(`${trainingId}.${w}`).digest('base64url').slice(0, 22);

/** Token QR berlaku untuk satu sesi latihan dan satu jendela waktu. */
export function makeToken(trainingId, nowMs = Date.now()) {
  const w = win(nowMs);
  return `${trainingId}.${w}.${sign(trainingId, w)}`;
}

/** Mengembalikan trainingId bila valid (jendela sekarang atau sebelumnya), selain itu null. */
export function verifyToken(token, nowMs = Date.now()) {
  if (typeof token !== 'string') return null;
  const [id, w, sig] = token.split('.');
  const trainingId = Number(id), window = Number(w);
  if (!Number.isInteger(trainingId) || !Number.isInteger(window) || !sig) return null;
  const now = win(nowMs);
  if (window !== now && window !== now - 1) return null;
  const expected = Buffer.from(sign(trainingId, window));
  const got = Buffer.from(sig);
  if (expected.length !== got.length || !timingSafeEqual(expected, got)) return null;
  return trainingId;
}
