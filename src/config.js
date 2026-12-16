export const config = {
  maxRadiusM: 200,          // batas keras radius (permintaan produk)
  maxAccuracyM: 100,        // tolak jika akurasi GPS lebih buruk dari ini (perlu dituning)
  qrWindowSec: 30,          // QR berganti tiap 30 detik
  checkinOpenBeforeMin: 30, // absen dibuka 30 menit sebelum mulai
  sessionTtlSec: 12 * 3600,
  loginMaxFails: 5,
  loginWindowSec: 15 * 60,
  selfSignupRoles: ['member', 'parent'], // coach/admin hanya dibuat admin
  signupMaxPerHour: 5,                   // per IP
  tzOffsetHours: 7,                      // batas bulan laporan memakai WIB (UTC+7, tanpa DST)
};
