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
**Output absensi per bulan dalam bentuk persentase.**

Alasan (usulan; mohon dikonfirmasi atau dikoreksi):
- Persentase butuh *penyebut* yang jelas (jumlah sesi yang wajib dihadiri tiap member).
  Aturan izin/sakit, libur, sesi dibatalkan, dan member pindah kelas belum diputuskan.
- Persentase dari data yang masih sedikit/belum bersih bisa menyesatkan dan memicu
  keputusan yang keliru (mis. penilaian member atau coach).
- Prioritas awal adalah memastikan absen masuk dengan benar. Data mentah tetap
  tersimpan, jadi laporan bisa ditambahkan nanti tanpa kehilangan riwayat.
- Cukup satu bulan data nyata dulu untuk menguji aturan hitungnya.

## Batasan dan risiko (perlu diverifikasi saat membangun)
- Akses lokasi di browser umumnya mewajibkan **HTTPS** dan izin dari pengguna.
- Lokasi GPS tidak selalu akurat (di dalam gedung bisa meleset puluhan meter) dan
  bisa dipalsukan dengan aplikasi *fake GPS*. Radius 200 m mengurangi, tetapi tidak
  menghilangkan, risiko absen dari jauh. Perlu QR yang berganti per sesi/berbatas waktu.
- Data lokasi dan data anak-anak bersifat sensitif: simpan seperlunya, batasi akses per peran.

## Langkah berikutnya
Putuskan lokasi latihan (koordinat), peran dan hak akses, serta stack teknis; lalu bangun MVP: login → generate QR → scan + cek radius → riwayat absen.
