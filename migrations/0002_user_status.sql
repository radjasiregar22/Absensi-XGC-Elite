-- Akun hasil sign up berstatus 'pending' sampai disetujui admin. Akun lama dan buatan admin = 'active'.
ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('pending','active'));
