# Absensi XGC Elite

Aplikasi web absensi: QR Code + scan + geotag (radius maks. 200 m). Lihat [RENCANA.md](RENCANA.md).

## Menjalankan
Stack: Cloudflare Workers + D1 (HTTPS otomatis). Panduan deploy dan uji lokal: [DEPLOY.md](DEPLOY.md).

```bash
npm install
npm test
```

## Alur MVP
1. **Sign up:** member dan parent mendaftar sendiri dari halaman login. Akun berstatus *menunggu* sampai admin menyetujui
   (tidak bisa login sebelum itu). Coach dan admin hanya dibuat admin. Pendaftaran dibatasi 5 per IP per jam.
2. Admin login, menyetujui/menolak pendaftar, menambah coach, dan menautkan parent ke member (form di halaman admin).
3. Coach/admin membuat sesi latihan (lokasi diambil dari GPS HP, radius 200 m) dan membuka QR-nya.
   QR berganti tiap 30 detik (token HMAC per sesi).
4. Member/coach scan QR. Server memeriksa: QR valid, dalam jadwal, akurasi GPS ≤ 100 m,
   jarak ≤ radius, belum absen. Semua pemeriksaan dilakukan di server.
5. Riwayat absen per orang; coach/admin melihat daftar hadir per sesi.

## Laporan kehadiran bulanan
Admin dan coach: bagian "Laporan kehadiran bulanan" (pilih bulan, unduh CSV). Member melihat ringkasan bulan ini
di riwayatnya; parent melihat ringkasan tiap anak. Aturan hitung:

- **Persen = sesi yang dihadiri ÷ sesi yang sudah selesai pada bulan itu**, dibulatkan 1 desimal. Sesi yang masih berlangsung belum dihitung.
- Hanya sesi yang berakhir **setelah akun aktif** yang dihitung (waktu akun dibuat admin, atau disetujui admin untuk sign up). Pendaftar yang baru bergabung tengah bulan tidak dirugikan.
- **Semua sesi dihitung untuk semua orang**: belum ada pengelompokan kelas (mis. KU13 vs KU14). Bila klub punya beberapa kelas, persen akan terlalu rendah untuk anggota yang tidak diwajibkan ikut sesi kelas lain. Ini keterbatasan terbesar saat ini.
- Belum ada status izin/sakit atau pembatalan sesi; semuanya dihitung sebagai tidak hadir.
- Batas bulan memakai WIB (UTC+7). Bulan tanpa sesi selesai ditampilkan "belum ada sesi", bukan 0%.
- CSV diawali BOM UTF-8 (agar Excel membaca benar) dan sel yang berawalan `=`, `+`, `-`, `@` dinetralkan.

## Belum ada (disengaja atau sisa pekerjaan)
- Pengelompokan kelas, status izin/sakit, dan pembatalan sesi (memengaruhi penyebut persen).
- Reset password, ubah/hapus pengguna dan sesi.
- Sign up belum punya verifikasi email atau CAPTCHA (mis. Cloudflare Turnstile); persetujuan admin adalah satu-satunya penjaga.
- Pembatas login: 5 gagal per IP+username → blokir 15 menit (disimpan di D1).
- Deteksi fake GPS: tidak mungkin dijamin dari web; QR berganti dan radius hanya mengurangi risiko.
- Batas 100 m akurasi GPS adalah tebakan awal, perlu dituning di lapangan.
