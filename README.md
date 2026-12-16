# Absensi XGC Elite

Aplikasi web absensi: QR Code + scan + geotag (radius maks. 200 m). Lihat [RENCANA.md](RENCANA.md).

## Menjalankan
Stack: Cloudflare Workers + D1 (HTTPS otomatis). Panduan deploy dan uji lokal: [DEPLOY.md](DEPLOY.md).

```bash
npm install
npm test
```

## Alur MVP
1. Admin login, menambah pengguna (member/coach/parent), menautkan parent ke member (`POST /api/parent-links`).
2. Coach/admin membuat sesi latihan (lokasi diambil dari GPS HP, radius 200 m) dan membuka QR-nya.
   QR berganti tiap 30 detik (token HMAC per sesi).
3. Member/coach scan QR. Server memeriksa: QR valid, dalam jadwal, akurasi GPS ≤ 100 m,
   jarak ≤ radius, belum absen. Semua pemeriksaan dilakukan di server.
4. Riwayat absen per orang; coach/admin melihat daftar hadir per sesi.

## Belum ada (disengaja atau sisa pekerjaan)
- **Persentase kehadiran bulanan**: sengaja ditunda (alasan di RENCANA.md). Data mentah sudah tersimpan.
- Reset password, ubah/hapus pengguna dan sesi.
- Pembatas login: 5 gagal per IP+username → blokir 15 menit (disimpan di D1).
- Deteksi fake GPS: tidak mungkin dijamin dari web; QR berganti dan radius hanya mengurangi risiko.
- Batas 100 m akurasi GPS adalah tebakan awal, perlu dituning di lapangan.
