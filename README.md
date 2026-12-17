# Absensi XGC Elite

Aplikasi web absensi: QR Code + scan + geotag (radius maks. 200 m). Lihat [RENCANA.md](RENCANA.md).

## Menjalankan
Stack: Cloudflare Workers + D1 (HTTPS otomatis). Panduan deploy dan uji lokal: [DEPLOY.md](DEPLOY.md).

```bash
npm install
npm test
```

## Alur MVP
1. **Sign up:** member mendaftar sendiri dari halaman login. Akun berstatus *menunggu* sampai admin menyetujui
   (tidak bisa login sebelum itu). Coach dan admin hanya dibuat admin. Pendaftaran dibatasi 5 per IP per jam.
2. Admin login, menyetujui/menolak pendaftar, dan menambah coach.
3. Coach/admin membuat sesi latihan (lokasi diambil dari GPS HP, radius 200 m) dan membuka QR-nya.
   QR berganti tiap 30 detik (token HMAC per sesi).
4. Member/coach scan QR. Server memeriksa: QR valid, dalam jadwal, akurasi GPS ≤ 100 m,
   jarak ≤ radius, belum absen. Semua pemeriksaan dilakukan di server.
5. Riwayat absen per orang; coach/admin melihat daftar hadir per sesi.

## Kelompok kelas
Ada 13 kelas tetap: Kelas Akademi, KU8, KU9, KU10, KU11, KU12, KU13, KU14, KU15, KU16, KU17, KU18, KU19-23.

- **Sign up:** member wajib memilih kelas. Admin melihat kelas pilihan pendaftar saat menyetujui dan bisa mengubahnya di bagian "Kelas anggota".
- **Member dan coach boleh di lebih dari satu kelas.** Admin menetapkan kelas lewat bagian "Kelas anggota" atau saat membuat akun.
- **Sesi** boleh menarget satu atau beberapa kelas (mis. KU13 + KU14). Sesi **tanpa kelas = untuk semua kelas**.
- **Absen:** member hanya bisa absen di sesi yang menarget salah satu kelasnya, atau sesi tanpa kelas. Coach dan admin tidak dibatasi.
- **Konsekuensi:** member tanpa kelas hanya bisa absen di sesi "semua kelas". Setelah fitur ini aktif, tetapkan kelas semua anggota lama sebelum membuat sesi berkelas.

## Izin dan sakit
- **Pengajuan:** member mengajukan untuk dirinya, coach untuk dirinya. Pilih sesi, jenis (izin/sakit), dan alasan (opsional, maks. 200 karakter). Status awal **menunggu persetujuan**. Member dan coach melihat status semua pengajuannya sendiri (menunggu/disetujui/ditolak) di bagian "Status izin / sakit saya".
- **Pencatatan langsung:** coach/admin mencatat untuk orang lain (mis. kabar dari orang tua lewat WhatsApp) dan langsung **disetujui**.
- **Persetujuan:** admin boleh memutuskan semua pengajuan; coach hanya pengajuan **member** (bukan miliknya sendiri atau coach lain). Pengajuan coach hanya diputuskan admin.
- **Batas waktu:** sesi harus untuk kelas orang tersebut, dan bisa diajukan sampai **7 hari setelah sesi selesai** (laporan terlambat diperbolehkan).
- **Setelah disetujui:** pemohon tidak bisa mengubah atau membatalkan sendiri; hanya coach/admin yang berwenang.
- **Hadir menang:** bila orang tersebut akhirnya absen (scan QR) di sesi itu, izin/sakitnya otomatis dihapus; sesi yang sudah tercatat hadir tidak bisa diajukan izin.
- **Dampak pada persen:** izin/sakit yang **disetujui** dikeluarkan dari penyebut, jadi tidak mengurangi persen. Pengajuan yang masih menunggu atau ditolak dihitung **alpa** (tidak hadir tanpa keterangan). Laporan menampilkan hadir, izin, sakit, alpa, dan total sesi.
- **Kebijakan bisa dibalik:** bila klub ingin izin/sakit tetap dihitung tidak hadir (hanya ditampilkan terpisah), ubah `excusedCountsAsAbsent` di `src/config.js` menjadi `true`. Ini **asumsi saya**; mohon dikonfirmasi dengan aturan klub.

### Bukti izin/sakit
- Saat mengajukan (atau kapan saja dari daftar status), pengaju boleh mengunggah **foto atau PDF** (mis. surat dokter). Foto dikecilkan otomatis di HP (sisi terpanjang 1600 px, JPEG); PDF maksimal 700 KB. Jenis file dicek dari isi file (bukan klaim klien): JPEG, PNG, WebP, atau PDF.
- **Siapa yang bisa melihat:** pengaju/anggota yang bersangkutan, admin, dan coach (hanya untuk member). Bukti coach hanya terlihat oleh admin dan dirinya. File disajikan dengan `nosniff` dan CSP `sandbox`; PDF diunduh, bukan dibuka di halaman.
- **Mengganti:** pengaju boleh mengganti selama belum disetujui; admin/coach yang berwenang kapan saja. Bukti ikut terhapus bila pengajuan dibatalkan atau anggota dihapus permanen.
- Disimpan base64 di D1 (tabel `absence_proofs`, migrasi `0009`) karena batas baris D1 sekitar 2 MB. Untuk puluhan hingga ratusan bukti ini cukup; bila jumlahnya jauh lebih besar, pindahkan ke R2. Bukti tidak wajib (belum ada aturan "sakit harus ada surat"). Surat dokter adalah data kesehatan: batasi siapa yang menjadi admin/coach.

## Laporan kehadiran bulanan
Admin dan coach: bagian "Laporan kehadiran bulanan" (pilih bulan, unduh CSV). Member melihat ringkasan bulan ini
di riwayatnya. Aturan hitung:

- **Persen = sesi yang dihadiri ÷ sesi yang sudah selesai pada bulan itu**, dibulatkan 1 desimal. Sesi yang masih berlangsung belum dihitung.
- Hanya sesi yang berakhir **setelah akun aktif** yang dihitung (waktu akun dibuat admin, atau disetujui admin untuk sign up). Pendaftar yang baru bergabung tengah bulan tidak dirugikan.
- **Penyebut mengikuti kelas:** sebuah sesi dihitung untuk seseorang bila sesi itu tidak menarget kelas mana pun, atau kelasnya beririsan dengan kelas orang tersebut. Kehadiran di sesi kelas lain tidak ikut dihitung (persen tidak bisa melebihi 100%).
- Laporan bisa difilter per kelas, dan CSV memuat kolom Kelas.
- **Detail di satu CSV:** tiap orang punya satu baris, dengan kolom tambahan di ujung: **Waktu check-in (WIB)** (tanggal, jam, nama sesi, jarak), **Sesi alpa**, **Sesi izin**, dan **Sesi sakit** (tanggal dan nama sesi), dipisah `;` dalam satu sel. Di layar, tiap orang punya "Detail sesi" yang bisa dibuka. Yang tercantum adalah sesi yang dihitung pada laporan itu (sudah selesai), jadi jumlahnya cocok dengan angka Hadir/Izin/Sakit/Alpa; izin/sakit yang masih menunggu atau ditolak dicatat sebagai alpa. Admin tidak ikut karena admin tidak bisa check-in (hanya member dan coach).
- Batas bulan memakai WIB (UTC+7). Bulan tanpa sesi selesai ditampilkan "belum ada sesi", bukan 0%.
- CSV diawali BOM UTF-8 (agar Excel membaca benar) dan sel yang berawalan `=`, `+`, `-`, `@` dinetralkan.

## Nomor WhatsApp dan lupa password
- **Sign up** wajib mengisi nomor WhatsApp (08…, +62…, atau 62… diterima; disimpan sebagai `628…`). Nomor tidak harus unik (kakak-adik boleh memakai nomor orang tua yang sama). Admin boleh mengisinya (opsional) saat menambah pengguna; pengguna yang sudah ada menambahkannya sendiri di bagian "Nomor WhatsApp" (butuh password saat ini).
- **Lupa password:** di halaman masuk → "Lupa password?" → isi username → kode 6 digit dikirim ke WhatsApp nomor yang tersimpan → isi kode dan password baru.
- Kode berlaku 10 menit, sekali pakai, hangus setelah 5 kali salah, disimpan sebagai HMAC (bukan teks asli). Permintaan dibatasi 3 per username dan 6 per IP per jam. Jawaban permintaan selalu sama (tidak membocorkan username yang ada atau yang punya nomor). Setelah berhasil, semua sesi login lama akun itu dicabut.
- **Bantuan admin:** bagian "Bantu pengguna (lupa password)" di halaman admin. Admin memilih member/coach lalu membuat **password sementara** acak (10 karakter, tampil sekali, mencabut semua sesi login pengguna itu), dan bisa mengisi/mengganti nomor WhatsApp pengguna. Hanya untuk member/coach aktif, tidak untuk admin. Pengguna lalu menggantinya sendiri di bagian "Ganti password" (butuh password saat ini; perangkat lain otomatis keluar).
- **Pengirim WhatsApp** diatur lewat variabel `WA_PROVIDER` dan secret `WA_TOKEN` (lihat DEPLOY.md). Adapter `fonnte` di `src/whatsapp.js` **ditulis dari ingatan dan belum diuji ke layanan sungguhan**; cocokkan dengan dokumentasi resmi sebelum dipakai. Tanpa `WA_PROVIDER`, tidak ada kode yang dikirim.
- Risiko: gateway WhatsApp tidak resmi yang memakai nomor biasa bisa membuat nomor itu diblokir WhatsApp (saya tidak bisa memastikan kebijakan penyedia tertentu). Nomor WhatsApp pengguna adalah data pribadi; aplikasi tidak menampilkannya di daftar mana pun.

## Anggota keluar
Bagian admin "Anggota keluar / tidak aktif":
- **Nonaktifkan:** akun langsung keluar dari semua perangkat, tidak bisa login, tidak muncul di laporan bulanan, dropdown izin/sakit, maupun bantuan admin. Riwayat absensinya **tetap tersimpan** dan akun bisa **diaktifkan kembali** kapan saja. Berlaku untuk member dan coach.
- **Hapus permanen:** hanya untuk **member yang sudah nonaktif**. Menghapus akun beserta seluruh riwayat absensi, izin/sakit, dan kelasnya; tidak bisa dibatalkan. Coach tidak bisa dihapus permanen karena tercatat sebagai pembuat sesi, cukup dinonaktifkan. Username yang dihapus bisa dipakai lagi.
- Migrasi `0007_left_at.sql` menambah kolom `users.left_at` (NULL = aktif).

## Peran staff (pengurus)
- Di form daftar ada pilihan **Member (pemain)** atau **Staff (pengurus)**. Coach dan admin **tidak** bisa dipilih saat daftar; keduanya dibuat admin lewat "Tambah pengguna" (admin juga bisa menambah staff).
- Staff ikut check-in (QR + GPS) **tanpa batas kelas**, melihat riwayat dan ringkasan sendiri, serta mengajukan izin/sakit untuk dirinya sendiri seperti member. Staff **tidak** punya hak kelola: tidak bisa membuat sesi, melihat laporan, atau menyetujui apa pun.
- Staff tampil dengan label **staff** di laporan (layar dan kolom Peran di CSV), daftar admin, dan daftar hadir sesi, sehingga terpisah dari pemain. Staff tidak wajib punya kelas; tanpa kelas, hanya sesi "semua kelas" yang dihitung sebagai penyebut persen. Admin bisa menetapkan kelas staff di "Kelas anggota".
- Implementasi: staff disimpan sebagai `role='member'` dengan `users.staff=1` (migrasi `0008_staff.sql`), karena batasan `CHECK(role)` di tabel `users` tidak bisa diubah tanpa membangun ulang tabel.

## Belum ada (disengaja atau sisa pekerjaan)
- Pembatalan sesi (sesi yang batal tetap dihitung; belum bisa dikeluarkan dari penyebut). Izin/sakit belum punya notifikasi, dan bukti belum bisa dihapus tanpa membatalkan pengajuan (hanya diganti).
- Daftar kelas tetap (tidak bisa diubah dari aplikasi); mengubahnya butuh migrasi database.
- Anak yang pindah kelas di tengah bulan: penyebut memakai kelas saat laporan dibuka, bukan riwayat kelas.
- Mengubah data pengguna lain (nama, username) dan membatalkan/menghapus sesi.
- Sign up belum punya verifikasi email atau CAPTCHA (mis. Cloudflare Turnstile); persetujuan admin adalah satu-satunya penjaga.
- Pembatas login: 5 gagal per IP+username → blokir 15 menit (disimpan di D1).
- Deteksi fake GPS: tidak mungkin dijamin dari web; QR berganti dan radius hanya mengurangi risiko.
- Batas 100 m akurasi GPS adalah tebakan awal, perlu dituning di lapangan.

## Catatan: peran parent dihapus
Peran *parent* (orang tua) dan penautan parent–member sudah dihapus dari aplikasi karena membingungkan. Tabel `parent_links` dan akun berperan parent yang sudah ada tetap di database (tidak dihapus), tetapi akun itu tidak bisa lagi memakai aplikasi.
