-- Nomor WhatsApp (format 628xxxxxxxxx) untuk kode reset password. Tidak unik: kakak-adik boleh memakai nomor orang tua yang sama.
ALTER TABLE users ADD COLUMN phone TEXT;

-- Satu kode reset aktif per pengguna. Kode disimpan sebagai HMAC, bukan teks asli.
CREATE TABLE password_resets (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0
);
