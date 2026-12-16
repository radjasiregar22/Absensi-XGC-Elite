export const config = {
  port: Number(process.env.PORT || 3000),
  dbFile: process.env.DB_FILE || 'absensi.db',
  // Wajib diisi di produksi. Dipakai untuk menandatangani token QR.
  qrSecret: process.env.QR_SECRET || 'dev-only-ganti-di-produksi',
  production: process.env.NODE_ENV === 'production',
  maxRadiusM: 200,          // batas keras radius (permintaan produk)
  maxAccuracyM: 100,        // tolak jika akurasi GPS lebih buruk dari ini (perlu dituning)
  qrWindowSec: 30,          // QR berganti tiap 30 detik
  checkinOpenBeforeMin: 30, // absen dibuka 30 menit sebelum mulai
  sessionTtlHours: 12,
};
if (config.production && config.qrSecret.startsWith('dev-only')) {
  throw new Error('QR_SECRET wajib di-set di produksi');
}
