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
**Pengelompokan kelas, status izin/sakit, dan pembatalan sesi.** Ketiganya menentukan *penyebut* persentase
kehadiran; aturan klub belum diputuskan, jadi belum dibuat.

**Laporan persentase bulanan** awalnya ditunda karena penyebutnya belum jelas. Sekarang dibuat dengan aturan
paling sederhana dan transparan (lihat README, bagian "Laporan kehadiran bulanan"), dengan angka mentah
"hadir X dari Y sesi" selalu ditampilkan di samping persen. Persen sebaiknya dibaca sebagai indikasi, bukan
dasar keputusan, sampai pengelompokan kelas ada.

## Batasan dan risiko (perlu diverifikasi saat membangun)
- Akses lokasi di browser umumnya mewajibkan **HTTPS** dan izin dari pengguna.
- Lokasi GPS tidak selalu akurat (di dalam gedung bisa meleset puluhan meter) dan
  bisa dipalsukan dengan aplikasi *fake GPS*. Radius 200 m mengurangi, tetapi tidak
  menghilangkan, risiko absen dari jauh. Perlu QR yang berganti per sesi/berbatas waktu.
- Data lokasi dan data anak-anak bersifat sensitif: simpan seperlunya, batasi akses per peran.

## Langkah berikutnya
Putuskan lokasi latihan (koordinat), peran dan hak akses, serta stack teknis; lalu bangun MVP: login → generate QR → scan + cek radius → riwayat absen.
