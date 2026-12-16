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

## Kelompok kelas
Ada 13 kelas tetap: Kelas Akademi, KU8, KU9, KU10, KU11, KU12, KU13, KU14, KU15, KU16, KU17, KU18, KU19-23.

- **Sign up:** member wajib memilih kelas; parent tidak (kelas anak ditentukan admin). Admin melihat kelas pilihan pendaftar saat menyetujui dan bisa mengubahnya di bagian "Kelas anggota".
- **Member dan coach boleh di lebih dari satu kelas.** Admin menetapkan kelas lewat bagian "Kelas anggota" atau saat membuat akun.
- **Sesi** boleh menarget satu atau beberapa kelas (mis. KU13 + KU14). Sesi **tanpa kelas = untuk semua kelas**.
- **Absen:** member hanya bisa absen di sesi yang menarget salah satu kelasnya, atau sesi tanpa kelas. Coach dan admin tidak dibatasi.
- **Konsekuensi:** member tanpa kelas hanya bisa absen di sesi "semua kelas". Setelah fitur ini aktif, tetapkan kelas semua anggota lama sebelum membuat sesi berkelas.

## Laporan kehadiran bulanan
Admin dan coach: bagian "Laporan kehadiran bulanan" (pilih bulan, unduh CSV). Member melihat ringkasan bulan ini
di riwayatnya; parent melihat ringkasan tiap anak. Aturan hitung:

- **Persen = sesi yang dihadiri ÷ sesi yang sudah selesai pada bulan itu**, dibulatkan 1 desimal. Sesi yang masih berlangsung belum dihitung.
- Hanya sesi yang berakhir **setelah akun aktif** yang dihitung (waktu akun dibuat admin, atau disetujui admin untuk sign up). Pendaftar yang baru bergabung tengah bulan tidak dirugikan.
- **Penyebut mengikuti kelas:** sebuah sesi dihitung untuk seseorang bila sesi itu tidak menarget kelas mana pun, atau kelasnya beririsan dengan kelas orang tersebut. Kehadiran di sesi kelas lain tidak ikut dihitung (persen tidak bisa melebihi 100%).
- Laporan bisa difilter per kelas, dan CSV memuat kolom Kelas.
- Belum ada status izin/sakit atau pembatalan sesi; semuanya dihitung sebagai tidak hadir.
- Batas bulan memakai WIB (UTC+7). Bulan tanpa sesi selesai ditampilkan "belum ada sesi", bukan 0%.
- CSV diawali BOM UTF-8 (agar Excel membaca benar) dan sel yang berawalan `=`, `+`, `-`, `@` dinetralkan.

## Belum ada (disengaja atau sisa pekerjaan)
- Status izin/sakit dan pembatalan sesi (memengaruhi penyebut persen); semuanya masih dihitung tidak hadir.
- Daftar kelas tetap (tidak bisa diubah dari aplikasi); mengubahnya butuh migrasi database.
- Anak yang pindah kelas di tengah bulan: penyebut memakai kelas saat laporan dibuka, bukan riwayat kelas.
- Reset password, ubah/hapus pengguna dan sesi.
- Sign up belum punya verifikasi email atau CAPTCHA (mis. Cloudflare Turnstile); persetujuan admin adalah satu-satunya penjaga.
- Pembatas login: 5 gagal per IP+username → blokir 15 menit (disimpan di D1).
- Deteksi fake GPS: tidak mungkin dijamin dari web; QR berganti dan radius hanya mengurangi risiko.
- Batas 100 m akurasi GPS adalah tebakan awal, perlu dituning di lapangan.
