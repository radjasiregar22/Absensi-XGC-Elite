export const config = {
  maxRadiusM: 200,          // batas keras radius (permintaan produk)
  maxAccuracyM: 100,        // tolak jika akurasi GPS lebih buruk dari ini (perlu dituning)
  qrWindowSec: 30,          // QR berganti tiap 30 detik
  checkinOpenBeforeMin: 30, // absen dibuka 30 menit sebelum mulai
  sessionTtlSec: 12 * 3600,
  loginMaxFails: 5,
  loginWindowSec: 15 * 60,
  selfSignupRoles: ['member', 'staff'], // coach/admin hanya dibuat admin
  signupMaxPerHour: 5,                   // per IP
  absenceDaysAfter: 7,                   // izin/sakit boleh diajukan sampai 7 hari setelah sesi selesai
  absenceNoteMax: 200,
  avatarMaxBytes: 150_000,               // foto profil (klien mengecilkan ke 256x256 JPEG)
  absenceProofMaxBytes: 700_000,         // bukti izin/sakit: foto/PDF maks. ~700 KB (batas baris D1 ~2 MB, disimpan base64)
  // Kebijakan persen: false = izin/sakit yang DISETUJUI dikeluarkan dari penyebut (tidak mengurangi persen).
  // true = tetap dihitung tidak hadir (hanya ditampilkan terpisah).
  excusedCountsAsAbsent: false,
  resetCodeTtlSec: 10 * 60,              // kode reset password berlaku 10 menit
  resetMaxAttempts: 5,                   // salah 5 kali -> kode hangus
  resetRequestsPerHour: 3,               // permintaan kode per username dan per IP
  tzOffsetHours: 7,                      // batas bulan laporan memakai WIB (UTC+7, tanpa DST)
};
