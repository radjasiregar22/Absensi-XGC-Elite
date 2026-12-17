# Deploy di Cloudflare (Workers + D1) — HTTPS otomatis

Aplikasi berjalan sebagai Cloudflare Worker, data di D1, halaman di Workers Assets.
Deploy kode berjalan otomatis dari branch `main`. Alamat `https://<nama-worker>.<akun>.workers.dev`
otomatis HTTPS, jadi kamera dan GPS HP berfungsi. ID database D1 sudah ada di `wrangler.jsonc`.

Auto-deploy hanya mengirim **kode**. Tiga hal berikut harus disiapkan sekali di dasbor Cloudflare
(nama menu bisa berubah; cek dokumentasi Cloudflare terbaru):

## 1. Buat tabel (D1 → `absensi-xgc-elite` → Console)
Tempel dan jalankan isi `migrations/0001_init.sql`, lalu `migrations/0002_user_status.sql`, **berurutan**.
Jalankan 0002 sebelum kode sign up ter-deploy; kode itu membaca kolom `status`.

## 2. Isi dua secret (Worker → Settings → Variables and Secrets, jenis *Secret*)
- `QR_SECRET`: teks acak panjang (untuk menandatangani QR). Tanpa ini API membalas 500.
- `SETUP_KEY`: teks acak panjang, hanya untuk membuat admin pertama.

Jangan menaruh nilainya di repo atau chat. Setelah mengubah secret, deploy ulang bila perlu agar berlaku.

## 3. Buat admin pertama dari HP
Buka `https://<alamat-worker>/#setup`, isi kunci setup (`SETUP_KEY`), nama, username, dan password
(min. 8 karakter), lalu **Buat admin**. Fitur ini hanya berfungsi selama **belum ada admin**; setelah
admin ada, selalu ditolak. Kunci yang salah dibatasi 5 kali per 15 menit per IP. Setelah selesai,
hapus secret `SETUP_KEY` supaya jalur ini tertutup sepenuhnya.

## Uji lokal
```bash
printf 'QR_SECRET=tes-lokal\nSETUP_KEY=tes-setup\n' > .dev.vars
npx wrangler d1 migrations apply absensi-xgc-elite --local
npm run dev
```

## Catatan
- Cadangan data: `npx wrangler d1 export absensi-xgc-elite --remote --output backup.sql` (butuh komputer).
- Hash password memakai PBKDF2 (maks. 100.000 iterasi di Workers); lebih lemah dari scrypt/argon2, jadi pakai password kuat.
- Batas free plan Cloudflare berubah dari waktu ke waktu; cek halaman harga D1/Workers terbaru.
- Menambah migrasi baru di kemudian hari harus dijalankan manual di D1 sebelum kode yang memakainya ter-deploy.


## Lupa password lewat WhatsApp (migrasi 0006)
1. Jalankan `migrations/0006_phone_reset.sql` di D1 Console **sebelum** versi baru tayang (menambah kolom `users.phone` dan tabel `password_resets`; aman untuk kode lama).
2. Pilih penyedia WhatsApp dan buat akunnya sendiri (saya tidak bisa membuatkan). Untuk `fonnte`: di Settings → Variables and secrets tambahkan variabel biasa `WA_PROVIDER` = `fonnte` dan secret `WA_TOKEN` = token dari penyedia. Cocokkan format API di `src/whatsapp.js` dengan dokumentasi resmi penyedia sebelum mengandalkannya.
3. Uji dengan akun yang nomornya Anda pegang: "Lupa password?" → kode harus masuk ke WhatsApp. Cek juga Logs Worker bila tidak masuk.
