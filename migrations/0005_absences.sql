-- Izin/sakit per (sesi, orang). Diajukan member/parent/coach (pending) atau dicatat langsung oleh staf (approved).
-- Hanya yang approved yang tidak mengurangi persen kehadiran.
CREATE TABLE absences (
  id INTEGER PRIMARY KEY,
  training_id INTEGER NOT NULL REFERENCES trainings(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('izin','sakit')),
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  decided_by INTEGER REFERENCES users(id),
  decided_at INTEGER,
  UNIQUE (training_id, user_id)
);
CREATE INDEX absences_status ON absences (status);
