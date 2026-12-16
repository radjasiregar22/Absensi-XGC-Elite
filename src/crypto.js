// Hanya WebCrypto (jalan di Cloudflare Workers dan Node).
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const unhex = (s) => Uint8Array.from(s.match(/../g) ?? [], (h) => parseInt(h, 16));
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export async function hmac(secret, msg) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(await crypto.subtle.sign('HMAC', key, enc.encode(msg)));
}

export const randomId = (bytes = 32) => b64url(crypto.getRandomValues(new Uint8Array(bytes)));

// PBKDF2-SHA256. Workers membatasi iterasi PBKDF2 maks. 100.000.
const ITER = 100_000;
async function derive(pw, salt, iter) {
  const key = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, key, 256));
}
export async function hashPassword(pw) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${ITER}$${hex(salt)}$${await derive(pw, salt, ITER)}`;
}
export const DUMMY_HASH = `pbkdf2$${ITER}$${'00'.repeat(16)}$${'00'.repeat(32)}`;
export async function checkPassword(pw, stored) {
  const [alg, iter, salt, want] = stored.split('$');
  if (alg !== 'pbkdf2') return false;
  return safeEqual(await derive(pw, unhex(salt), Number(iter)), want);
}
