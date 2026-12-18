-- Foto profil (opsional), satu per pengguna. Disimpan base64 di D1; klien mengecilkan ke 256x256 JPEG (~20-40 KB).
-- Ikut terhapus bersama penggunanya.
CREATE TABLE avatars (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  mime TEXT NOT NULL,
  data TEXT NOT NULL,
  size INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
