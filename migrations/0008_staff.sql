-- Staff (pengurus): akun berperan 'member' dengan penanda staff=1. Dipisah lewat kolom karena CHECK(role) di tabel users
-- tidak bisa diubah tanpa membangun ulang tabel. Staff ikut check-in tanpa batas kelas dan tidak punya hak kelola.
ALTER TABLE users ADD COLUMN staff INTEGER NOT NULL DEFAULT 0;
