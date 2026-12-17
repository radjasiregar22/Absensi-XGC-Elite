-- Bukti izin/sakit (foto surat dokter atau PDF kecil), satu per pengajuan. Disimpan base64 di D1 (batas baris D1 ~2 MB,
-- jadi file dibatasi ~700 KB; foto dikecilkan di sisi klien). Ikut terhapus bersama pengajuannya.
CREATE TABLE absence_proofs (
  absence_id INTEGER PRIMARY KEY REFERENCES absences(id) ON DELETE CASCADE,
  mime TEXT NOT NULL,
  data TEXT NOT NULL,
  size INTEGER NOT NULL,
  uploaded_by INTEGER NOT NULL REFERENCES users(id),
  uploaded_at INTEGER NOT NULL
);
