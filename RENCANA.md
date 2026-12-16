# Rencana Satu Halaman — Absensi XGC Elite

## Masalah dan pengguna
Proses absensi **member** dan **coaches** tidak efisien dan menyulitkan **admin** dalam pencatatan.
Pengguna: member, orang tua (parents), coaches, dan admin.

## Solusi yang dipilih
Aplikasi web absensi yang sederhana dan aman, dibuka lewat browser di HP masing-masing
member, parents, dan coaches. Tidak perlu instal aplikasi.

## Fitur inti
1. **QR Code** — QR untuk setiap sesi latihan, dibuat oleh coach/admin.
2. **Scan QR + Geotag** — absen hanya sah jika QR valid **dan** lokasi HP berada dalam
   radius **maksimal 200 m** dari lokasi latihan.
3. **Pencatatan otomatis** — setiap absen tersimpan (siapa, sesi, waktu, koordinat) sehingga admin tidak mencatat manual.

## Sengaja belum dibuat, beserta alasannya
**Status izin/sakit dan pembatalan sesi.** Keduanya menentukan *penyebut* persentase kehadiran; aturan klub
belum diputuskan, jadi semuanya masih dihitung tidak hadir.

**Sudah dibuat setelah rencana awal:** laporan persentase bulanan (angka mentah "hadir X dari Y sesi" selalu
ditampilkan di samping persen) dan kelompok kelas (Kelas Akademi, KU8–KU18, KU19-23) yang menentukan siapa
boleh absen di sesi mana dan sesi mana yang dihitung untuk siapa. Aturannya ada di README.

## Batasan dan risiko (perlu diverifikasi saat membangun)
- Akses lokasi di browser umumnya mewajibkan **HTTPS** dan izin dari pengguna.
- Lokasi GPS tidak selalu akurat (di dalam gedung bisa meleset puluhan meter) dan
  bisa dipalsukan dengan aplikasi *fake GPS*. Radius 200 m mengurangi, tetapi tidak
  menghilangkan, risiko absen dari jauh. Perlu QR yang berganti per sesi/berbatas waktu.
- Data lokasi dan data anak-anak bersifat sensitif: simpan seperlunya, batasi akses per peran.

## Langkah berikutnya
Putuskan lokasi latihan (koordinat), peran dan hak akses, serta stack teknis; lalu bangun MVP: login → generate QR → scan + cek radius → riwayat absen.
