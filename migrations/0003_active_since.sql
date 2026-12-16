-- Waktu akun mulai aktif (detik epoch). Dipakai agar laporan bulanan hanya menghitung sesi
-- setelah seseorang bergabung. 0 = dihitung sejak awal (akun lama).
ALTER TABLE users ADD COLUMN active_since INTEGER NOT NULL DEFAULT 0;
