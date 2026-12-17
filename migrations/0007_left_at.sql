-- Anggota yang sudah keluar: akun dinonaktifkan (left_at diisi), riwayat tetap ada. NULL = masih aktif.
ALTER TABLE users ADD COLUMN left_at INTEGER;
