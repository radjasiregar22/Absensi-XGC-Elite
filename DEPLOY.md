# Deploy dengan HTTPS

Kamera (scan QR) dan GPS di browser HP hanya jalan di **HTTPS**. Aplikasi ini butuh server Node
yang terus hidup dan penyimpanan file (SQLite), jadi bukan hosting statis.

## Opsi A — VPS + domain (HTTPS otomatis lewat Caddy)
Syarat: VPS dengan Docker + Docker Compose, domain yang A-record-nya ke IP VPS, port 80/443 terbuka.
```bash
git clone <repo> && cd Absensi-XGC-Elite
printf 'DOMAIN=absen.contoh.com\nQR_SECRET=%s\n' "$(openssl rand -hex 32)" > .env
docker compose up -d --build
docker compose exec -e ADMIN_PASSWORD='isi-password-kuat' app node src/seed.js
```
Buka `https://absen.contoh.com` di HP. Sertifikat diurus Caddy (Let's Encrypt).

## Opsi B — platform PaaS (HTTPS disediakan platform)
Pakai `Dockerfile` di repo ini di platform yang mendukung container + disk persisten
(misalnya Fly.io atau Render; saya belum menguji keduanya, cek dokumentasi terbaru masing-masing).
Env wajib: `NODE_ENV=production` (sudah di Dockerfile), `QR_SECRET` (acak, panjang), `TRUST_PROXY=1`.
Pasang disk persisten di `/data` — **tanpa itu database hilang tiap redeploy**.
Lalu jalankan `node src/seed.js` sekali dengan `ADMIN_PASSWORD` untuk membuat admin.

## Catatan
- Cadangkan file `/data/absensi.db` secara berkala.
- Jalankan hanya **satu** instance (pembatas login ada di memori, SQLite satu file).
- Untuk uji cepat di HP tanpa deploy, tunnel HTTPS (mis. Cloudflare Tunnel) ke `localhost:3000` bisa dipakai.
