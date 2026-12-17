# Rencana Satu Halaman — Absensi XGC Elite

## Masalah dan pengguna
Proses absensi **member** dan **coaches** tidak efisien dan menyulitkan **admin** dalam pencatatan.
Pengguna: member, coaches, dan admin. (Peran orang tua sempat dibuat lalu dihapus karena membingungkan.)

## Solusi yang dipilih
Aplikasi web absensi yang sederhana dan aman, dibuka lewat browser di HP masing-masing
member dan coaches. Tidak perlu instal aplikasi.

## Fitur inti
1. **QR Code** — QR untuk setiap sesi latihan, dibuat oleh coach/admin.
2. **Scan QR + Geotag** — absen hanya sah jika QR valid **dan** lokasi HP berada dalam
   radius **maksimal 200 m** dari lokasi latihan.
3. **Pencatatan otomatis** — setiap absen tersimpan (siapa, sesi, waktu, koordinat) sehingga admin tidak mencatat manual.

## Sengaja belum dibuat, beserta alasannya
**Pembatalan sesi, lampiran izin/sakit (mis. surat dokter), dan notifikasi.** Pembatalan sesi memengaruhi
penyebut persentase tetapi aturan klub belum diputuskan; sesi yang batal sementara tetap dihitung.

**Sudah dibuat setelah rencana awal:** laporan persentase bulanan, kelompok kelas (Kelas Akademi, KU8–KU18,
KU19-23), dan status izin/sakit dengan persetujuan coach/admin. Aturannya ada di README; kebijakan izin/sakit
terhadap persentase adalah asumsi yang perlu dikonfirmasi dengan aturan klub.

## Batasan dan risiko (perlu diverifikasi saat membangun)
- Akses lokasi di browser umumnya mewajibkan **HTTPS** dan izin dari pengguna.
- Lokasi GPS tidak selalu akurat (di dalam gedung bisa meleset puluhan meter) dan
  bisa dipalsukan dengan aplikasi *fake GPS*. Radius 200 m mengurangi, tetapi tidak
  menghilangkan, risiko absen dari jauh. Perlu QR yang berganti per sesi/berbatas waktu.
- Data lokasi dan data anak-anak bersifat sensitif: simpan seperlunya, batasi akses per peran.

## Langkah berikutnya
Putuskan lokasi latihan (koordinat), peran dan hak akses, serta stack teknis; lalu bangun MVP: login → generate QR → scan + cek radius → riwayat absen.
