# Deploy di Cloudflare (Workers + D1) — HTTPS otomatis

Aplikasi berjalan sebagai Cloudflare Worker, data di D1, halaman di Workers Assets.
Alamat `https://absensi-xgc-elite.<akun>.workers.dev` otomatis HTTPS, jadi kamera dan GPS HP berfungsi.
Database D1 `absensi-xgc-elite` sudah dibuat dan ID-nya sudah ada di `wrangler.jsonc`.

Jalankan **sekali** di komputer yang punya Node.js >= 22.13 (bukan di HP):

```bash
git clone https://github.com/radjasiregar22/Absensi-XGC-Elite && cd Absensi-XGC-Elite
git checkout claude/modest-ptolemy-meyjy3
npm install
npx wrangler login
```
```bash
npx wrangler d1 migrations apply absensi-xgc-elite --remote
```
```bash
npx wrangler secret put QR_SECRET
```
Isi dengan teks acak panjang (mis. keluaran `openssl rand -hex 32`). Jangan dibagikan.
```bash
npx wrangler deploy
```
Buat akun admin pertama (ganti passwordnya):
```bash
ADMIN_PASSWORD='isi-password-kuat' node scripts/admin-sql.mjs > admin.sql
npx wrangler d1 execute absensi-xgc-elite --remote --file admin.sql
rm admin.sql
```
Login dengan username `admin`. Perintah migrasi di atas sudah mencakup semua berkas di `migrations/` (termasuk status akun untuk sign up).

## Uji lokal
```bash
printf 'QR_SECRET=tes-lokal\n' > .dev.vars
npx wrangler d1 migrations apply absensi-xgc-elite --local
npm run dev
```

## Catatan
- Secret `QR_SECRET` tidak boleh ada di repo. Mengganti nilainya membuat semua QR lama tak valid (aman).
- Cadangan data: `npx wrangler d1 export absensi-xgc-elite --remote --output backup.sql`.
- Batasan PBKDF2 di Workers (maks. 100.000 iterasi) dipakai untuk hash password; ini lebih lemah daripada scrypt/argon2, jadi gunakan password kuat.
- Batas free plan Cloudflare berubah dari waktu ke waktu; cek halaman harga D1/Workers terbaru.
